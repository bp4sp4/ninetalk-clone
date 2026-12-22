namespace NineTalkDaemon;

/// <summary>
/// Sends to one friend (texts, each a message of its own, and/or images and files) through the PC KakaoTalk window.
///
/// Steps (all Win32 messages, no global keyboard/mouse input):
/// 1. Put the name into the friend tab's search box (WM_SETTEXT) and count the result rows on a capture.
///    0 rows → not_found, 2+ rows → duplicate_name; nothing is opened.
/// 2. Enter in the search box opens the chat with the (single) result; pressed again, then the result is
///    double-clicked, when nothing opens. See <see cref="OpenChatAsync"/>.
/// 3. The new chat window's title (GetWindowText) must equal the name, else room_mismatch. Only spaces may differ
///    (they are the least sure part of a name read off the screen): the search found one friend with these letters.
/// 4. The text goes into the chat's RichEdit with EM_REPLACESEL. In dry-run the daemon stops here, clears
///    the input and closes the chat. Otherwise the yellow "전송" button is clicked, and an empty input
///    afterwards confirms the send.
/// 5. Images (if any, before or after the text): each goes on the clipboard and is pasted into the chat;
///    KakaoTalk shows its image-send window, whose "전송" button is clicked (WM_CLOSE in dry-run).
///    See <see cref="SendPastedAsync"/>. Files after the images, each through KakaoTalk's file window (Ctrl+T
///    opens a Windows "열기" dialog; the path goes in, 열기 is pressed; cancelled in dry-run). Pasting a file does
///    nothing in KakaoTalk for Windows. See <see cref="SendFileAsync"/>.
/// 6. The chat window is closed (WM_CLOSE) unless it was already open before; after images or files only once
///    their upload had its time, while the next recipients are sent to (<see cref="UploadingChats"/>). If KakaoTalk
///    asks something instead (an image still uploading), the chat is left open and the question untouched.
/// The user can work in another program meanwhile: see <see cref="UserWindow"/>.
///
/// Verified on KakaoTalk 26.8: a real message went out through the "전송" button click. Posted Enter keys
/// do not send, and text set with WM_SETTEXT leaves the button disabled (README, "발송").
/// </summary>
static class KakaoSender
{
    /// <summary>Between a text and what follows it, so they arrive in order.</summary>
    internal const int TextPauseMs = 500;
    const int SearchCloseX = 295, SearchCloseY = 73; // "X" beside the friend search box, ContactListView coords

    /// <summary>
    /// Returns null when everything went out (or, in dry-run, would have), otherwise an error code. Once a
    /// part has gone out a later failure is "partial_sent", so the dashboard does not send it all again.
    /// </summary>
    public static async Task<string?> SendOneAsync(KakaoWindow kakao, string name, bool byName, IReadOnlyList<string> texts, IReadOnlyList<byte[]> images,
        IReadOnlyList<string> photoPaths, IReadOnlyList<string> filePaths, bool imageFirst, bool dryRun, SendSession job, CancellationToken ct)
    {
        var log = job.Log;
        job.User.Remember(kakao.ProcessId, kakao.Main);
        var s = Native.GetDpiForWindow(kakao.Main) / 96.0;
        int S(int v) => (int)Math.Round(v * s);
        if (kakao.FriendSearchEdit == IntPtr.Zero || kakao.FriendSearchList == IntPtr.Zero)
            throw new InvalidOperationException("카카오톡 친구 검색창을 찾지 못했습니다.");

        if (!kakao.FriendTabSelected)
        {
            FriendListReader.Click(kakao.OnlineView, S(FriendListReader.TabX), S(FriendListReader.FriendTabY));
            await Task.Delay(400, ct);
            if (!kakao.FriendTabSelected) throw new InvalidOperationException("카카오톡 친구 탭으로 바꾸지 못했습니다.");
        }

        try
        {
            // 1. Search and count results.
            Native.SetText(kakao.FriendSearchEdit, name);
            await Task.Delay(700, ct);
            int rows = await CountSearchRowsAsync(kakao, s, ct);
            // KakaoTalk can draw the results late when busy: an empty result is looked at a few more times
            // before the friend counts as not found.
            // With thousands of friends the search takes seconds (it found nobody after 2 s for two friends who were
            // there, 2026-12-18): up to ~5.5 s, as the name check at friend import waits.
            bool retried = false;
            for (int retry = 0; rows == 0 && retry < 8; retry++)
            {
                retried = true;
                await Task.Delay(500, ct);
                rows = await CountSearchRowsAsync(kakao, s, ct);
            }
            // Rows are counted by their pictures; a picture that is nearly white is not seen. Then the names are read:
            // lines that are this very name count. A line one letter off may be a second friend of the name, misread:
            // it counts, too, so two such friends end as duplicate_name, never as one.
            bool byPicture = rows > 0;
            if (rows == 0)
            {
                try
                {
                    using var list = Capture.Child(kakao.Main, kakao.FriendSearchList);
                    // PaddleOCR first, as at friend import: Windows OCR reads 복 as 목, so "사복)" names never matched
                    // (2026-12-18). Windows OCR still reads when PaddleOCR finds nothing (names drawn in another colour).
                    // A line one letter off, or one not read at all, may be a second friend of the name: it counts too.
                    int Rows(string how, IReadOnlyList<IReadOnlyList<string>> lines)
                    {
                        int named = lines.Count(read => read.Any(text => KakaoNames.Fits(text, name, byName)));
                        // By a student's name: any other line may be a friend of that name, too, and Enter opens the first.
                        if (byName)
                        {
                            log($"  검색 결과에 사진이 보이지 않아 글자로 읽음({how}): 줄 {lines.Count}개, 학생 이름이 맞는 줄 {named}개");
                            return named > 0 ? lines.Count : 0;
                        }
                        int near = lines.Count(read => !read.Any(text => KakaoNames.Same(text, name)) && read.Any(text => OneLetterOff(text, name)));
                        int unread = lines.Count(read => read.Count == 0);
                        log($"  검색 결과에 사진이 보이지 않아 글자로 읽음({how}): 줄 {lines.Count}개, 이름과 같은 줄 {named}개, 한 글자만 다른 줄 {near}개, 못 읽은 줄 {unread}개");
                        return named > 0 ? named + near + unread : 0;
                    }
                    if (list is not null)
                    {
                        try
                        {
                            if (FriendListReader.ReadNameLines(list, s) is { } precise) rows = Rows("정밀 인식", precise);
                        }
                        catch (Exception ex) { log("  정밀 인식이 멈춤: " + ex.GetType().Name); }
                        if (rows == 0)
                            rows = Rows("예비 인식", (await Ocr.RecognizeAsync(list, 2f)).Select(line => (IReadOnlyList<string>)new[] { line.Text }).ToList());
                    }
                }
                catch (Exception ex) { log("  검색 결과를 글자로 읽지 못함: " + ex.GetType().Name); }
            }
            // Results drawn late may also be drawn part by part: a count found on a retry is taken only after one
            // more look, and the larger count wins (one of two same-named friends must never pass as the only one).
            if (retried && rows > 0)
            {
                await Task.Delay(500, ct);
                rows = Math.Max(rows, await CountSearchRowsAsync(kakao, s, ct));
            }
            // Counted by pictures, one friend may be two (a nearly white picture is not seen), and by a student's name
            // the title of either would pass: only one line of text is one friend. Not to be read: not sent.
            if (byName && rows == 1 && byPicture)
            {
                int lines = 0;
                try
                {
                    using var list = Capture.Child(kakao.Main, kakao.FriendSearchList);
                    var dark = list is null ? null : FriendListReader.ReadNameLines(list, s);
                    lines = dark?.Count ?? 0;
                    // No dark line at all: KakaoTalk drew the whole name in its search colour, so it is just the name.
                    if (list is not null && dark is { Count: 0 })
                        lines = (await Ocr.RecognizeAsync(list, 2f)).Count(line => KakaoNames.Fits(line.Text, name, byName) || OneLetterOff(line.Text, name));
                }
                catch (Exception ex) { log("  이름 줄을 세지 못함: " + ex.GetType().Name); }
                log($"  학생 이름으로 찾음: 이름 줄 {lines}개");
                if (lines != 1) return "duplicate_name";
            }
            log($"  검색 결과 {rows}명");
            if (rows == 0) return "not_found";
            if (rows > 1) return "duplicate_name";

            // 2. Open the chat with the single result. Waited for even when stopped: a chat that opens later would be left behind.
            if (job.Stopping) return Stopped;
            var (chat, openedByUs) = await OpenChatAsync(kakao, name, byName, s, log, CancellationToken.None);
            await job.User.GiveBackAsync(chat);
            if (chat == IntPtr.Zero) return "send_failed";

            bool keepOpen = false, ours = openedByUs;
            var uploading = DateTime.MinValue; // until when an upload may still run in this chat
            try
            {
                // 3. Exact title check.
                var title = kakao.Title(chat);
                log($"  채팅창 0x{chat:X} {Native.ClassName(chat)} (새로 열림: {openedByUs}), 자식: "
                    + string.Join(", ", Native.ChildWindows(chat).Select(h => Native.ClassName(h)).Distinct()));
                if (!KakaoNames.Fits(title, name, byName))
                {
                    log($"  채팅방 제목이 이름과 다름 (제목 {title.Length}자, 이름 {name.Length}자, {KakaoNames.Difference(title, name)})");
                    // It may be a chat the user opened meanwhile: not closed on what they are writing.
                    if (openedByUs && MessageInput(chat) is var box && box != IntPtr.Zero && Native.TextLength(box) > 0
                        && SendButtonLit(chat) != false) // the length alone may be of what was sent last
                    {
                        keepOpen = true;
                        log("  그 채팅창에 쓰던 글이 있어 닫지 않음");
                    }
                    return "room_mismatch";
                }
                // The same person again in one job: the chat is still open for the last upload.
                if (job.Uploads.Take(chat) is DateTime until) { ours = true; uploading = until; }

                // The window can show up a moment before its message box is made.
                var input = await WaitForAsync<IntPtr>(3000, () => MessageInput(chat) is var box && box != IntPtr.Zero ? box : null) ?? IntPtr.Zero;
                if (input == IntPtr.Zero) { log("  입력창을 찾지 못함"); return "send_failed"; }
                // A draft KakaoTalk kept for this chat may be put in just after the box is made.
                if (openedByUs) await Task.Delay(400, ct);
                // Someone's unsent draft: never overwrite it or send it along.
                // A length of 0 is surely empty. A length above 0 may be stale: WM_GETTEXTLENGTH has reported the
                // last sent text after a send, which would stop every send here. So then the yellow "전송" button
                // decides (KakaoTalk lights it only while its input holds text), watched for about a second in case
                // a draft is drawn late. A failed capture stops the send: never overwrite what we could not see.
                // What the box held when its length was above 0 but the button stayed grey. Put back if the button
                // then never lights for our text either: on such a PC the button check does not work (another
                // theme or scaling), so that may have been a real draft we could not see.
                string? unconfirmed = null;
                if (Native.TextLength(input) > 0)
                {
                    for (int i = 0; i < 6; i++)
                    {
                        await Task.Delay(200, ct);
                        var lit = SendButtonLit(chat);
                        if (lit is null) { log("  채팅창을 캡처하지 못해 입력창을 확인할 수 없음"); return "send_failed"; }
                        if (lit == true) { log("  입력창에 쓰던 글이 있어 건드리지 않음 (전송 버튼이 켜져 있음)"); return "input_not_empty"; }
                    }
                    log($"  입력창 글자 수 {Native.TextLength(input)} 이지만 전송 버튼이 꺼져 있어 빈 것으로 봄");
                    unconfirmed = Native.GetText(input);
                }
                // The button never lit for our text: the box is put back as it was (see unconfirmed above).
                void PutBack()
                {
                    if (unconfirmed is { Length: > 0 })
                    {
                        Native.ReplaceText(input, unconfirmed, undoable: false);
                        log("  전송 버튼을 알아보지 못해 입력창을 원래대로 되돌림");
                    }
                    else Native.ClearText(input);
                }

                int sentSteps = 0, pause = 0; // pause: before the next step
                bool textSent = false; // the box may still report the last text from then on
                string Failed(string detail)
                {
                    log("  실패: " + detail);
                    return sentSteps > 0 ? "partial_sent" : "send_failed";
                }

                async Task<string?> TextStep(string text)
                {
                    // Since the last step (a long upload, say) somebody may have started to write here: theirs is not written over.
                    if (sentSteps > 0 && SendButtonLit(chat) != false)
                    {
                        keepOpen = true;
                        log("  다음 메시지를 넣기 전에 입력창에 다른 글이 있어(또는 볼 수 없어) 멈춤");
                        return "partial_sent";
                    }
                    // Text into the input, then the yellow "전송" button. From here on no wait can be cancelled,
                    // so the box is always sent, put back or cleared, never left holding our text.
                    Native.ReplaceText(input, text);
                    await Task.Delay(300, CancellationToken.None);
                    if (Native.TextLength(input) == 0) { PutBack(); return Failed("입력창에 문구가 들어가지 않음"); }
                    // A draft that turned up after the check above would go out along with our text. Only when both
                    // are surely there: if the box reads back differently (an emoji kept as a picture), the text is
                    // sent as before and the lengths are in the log.
                    var held = InputText.Compare(Native.GetText(input), text);
                    log($"  입력창 확인: {held} (문구 {text.Length}자, 입력창 {Native.TextLength(input)}자)");
                    // Other: the draft replaced our text. Only in a chat just opened, where drafts arrive late; in one
                    // that was open before, the box may still report what was sent last.
                    if (held == InputText.Held.OursAndMore || (held == InputText.Held.Other && openedByUs && !textSent))
                    {
                        keepOpen = true;
                        log("  쓰던 글이 들어 있어 보내지 못함 (입력창을 그대로 두고 채팅창을 열어 둠)");
                        return sentSteps > 0 ? "partial_sent" : "input_not_empty";
                    }

                    // It turns yellow only once KakaoTalk has registered the text, which doubles as a check
                    // that the text really went in.
                    Point? button = null;
                    for (int i = 0; i < 10 && button is null; i++)
                    {
                        button = FindSendButton(chat);
                        if (button is null) await Task.Delay(150, CancellationToken.None);
                    }
                    log(button is Point p ? $"  전송 버튼 {p.X},{p.Y} (채팅창 기준)" : "  전송 버튼을 찾지 못함");

                    if (dryRun)
                    {
                        log("  [dry-run] 입력창에 넣기까지만 하고 보내지 않음");
                        SaveInputArea(chat, input, log);
                        await Task.Delay(1500, CancellationToken.None); // time to look at it
                        if (button is null) { PutBack(); return Failed("전송 버튼 없음"); }
                        Native.ClearText(input);
                        return null;
                    }
                    if (button is not Point click) { PutBack(); return Failed("전송 버튼 없음"); }
                    if (job.Stopping)
                    {
                        log("  중단을 눌러 보내기 전에 문구를 지움");
                        Native.ClearText(input);
                        return sentSteps > 0 ? "partial_sent" : Stopped;
                    }

                    FriendListReader.Click(chat, click.X, click.Y);
                    bool? lit = true;
                    // Sent = the button went back to grey (KakaoTalk emptied its input). WM_GETTEXTLENGTH is not
                    // used: on a real send it still reported the old text, which once turned a sent message
                    // into send_failed.
                    for (int i = 0; i < 35; i++)
                    {
                        await Task.Delay(200, CancellationToken.None); // never abandon a send half-way
                        lit = SendButtonLit(chat);
                        if (lit == false)
                        {
                            sentSteps++;
                            textSent = true;
                            unconfirmed = null; // what the box reported was sent long ago, not a draft
                            pause = TextPauseMs;
                            return null;
                        }
                        // Minimized by the user: nothing can be seen until it is back.
                        if (lit is null && Native.IsIconic(chat))
                        {
                            Native.ShowWindow(chat, Native.SW_SHOWNOACTIVATE);
                            await job.User.GiveBackAsync();
                        }
                        // The click got lost (the mouse moved over the window just then). The button is lit and the box
                        // still holds exactly our text, so nothing went out; if the first click is only late, the second
                        // one meets an empty box and does nothing.
                        if (i is 8 or 18 && lit == true && InputText.Compare(Native.GetText(input), text) == InputText.Held.Ours
                            && FindSendButton(chat) is Point again)
                        {
                            log("  전송 버튼이 눌리지 않아 다시 누름");
                            FriendListReader.Click(chat, again.X, again.Y);
                        }
                    }
                    if (lit is null)
                    {
                        keepOpen = true;
                        log("  전송 버튼을 누른 뒤 채팅창을 볼 수 없음 (보냈는지 알 수 없음)");
                        return "unknown_result";
                    }
                    Native.ClearText(input);
                    return Failed("전송 버튼을 누른 뒤에도 버튼이 활성 상태로 남음");
                }

                // Images first (one pasted on its own, several as a bundle through KakaoTalk's file window), then files
                // (each through that window).
                var photos = photoPaths.Count > 1 && !job.PhotosOneByOne
                    ? photoPaths.Chunk(SendSession.BundleMax).SelectMany((group, at) => group.Length > 1
                        ? new[] { PhotoBundle(group, images.Skip(at * SendSession.BundleMax).Take(group.Length).ToList()) }
                        : new[] { ImagePaste(images[at * SendSession.BundleMax]) })
                    : images.Select(ImagePaste);
                var pastes = photos.Concat(filePaths.Select(FileItem)).ToList();
                var steps = new List<Func<Task<string?>>>();
                var textSteps = texts.Select(text => (Func<Task<string?>>)(() => TextStep(text)));
                if (!imageFirst) steps.AddRange(textSteps);
                for (int n = 0; n < pastes.Count; n++)
                {
                    var item = pastes[n];
                    var label = $"{item.What} {pastes.Take(n + 1).Count(p => p.What == item.What)}";
                    steps.Add(() => AttachStep(item, label));
                }
                async Task<string?> AttachStep(Pasted item, string label)
                {
                    // A bundle an earlier try could not send: straight to one by one.
                    bool skip = item.OneByOne is not null && job.PhotosOneByOne;
                    var (problem, unsure) = skip ? ("묶어 보내지 못한 PC", false)
                        : item.FilePaths is null
                        ? await SendPastedAsync(kakao, chat, input, item, dryRun, job)
                        : await SendFileAsync(kakao, chat, input, item, dryRun, job);
                    await job.User.GiveBackAsync();
                    if (problem is not null && !unsure && item.OneByOne is not null)
                    {
                        // Nothing went out: the same photos, each pasted on its own.
                        log($"  {label}: {problem} → 한 장씩 보냄");
                        job.PhotosOneByOne = true;
                        for (int one = 0; one < item.OneByOne.Count; one++)
                        {
                            if (!await job.PauseAsync(one > 0 ? pause : 0)) return sentSteps > 0 ? "partial_sent" : Stopped;
                            if (await AttachStep(ImagePaste(item.OneByOne[one]), $"{label}의 {one + 1}번째") is string failed) return failed;
                        }
                        return null;
                    }
                    if (problem is not null && unsure)
                    {
                        // Whether it went out is unknown (a window left over, or a file with no window):
                        // it must not be offered for sending again.
                        log($"  {label}: {problem} (보냈는지 알 수 없음)");
                        keepOpen = true; // closing the chat would drop what may be on its way
                        return "unknown_result";
                    }
                    // A file step fails the same way for everyone (the window is the same each time):
                    // "_stop" tells the job to stop instead of sending everyone the text without the file.
                    if (problem is not null) return Failed($"{label}: {problem}") + (item.FilePaths is not null ? StopSuffix : "");
                    if (dryRun) return null;
                    sentSteps++;
                    uploading = job.Uploads.Uploading(item.Size, item.MaxUploadWaitMs, uploading);
                    pause = SendSession.NextStepMs(item.Size);
                    log($"  {label} 보냄 (올라가는 동안 채팅창을 {(uploading - DateTime.Now).TotalSeconds:F0}초 열어 둠)");
                    return null;
                }
                if (imageFirst) steps.AddRange(textSteps);
                try
                {
                    foreach (var step in steps)
                    {
                        if (!await job.PauseAsync(pause)) return sentSteps > 0 ? "partial_sent" : Stopped;
                        pause = 0;
                        if (await step() is string error) return error;
                    }
                }
                catch (Exception ex) when (sentSteps > 0)
                {
                    // Part of it already went out: never let it be recorded as a plain failure (sent again).
                    log("  일부 보낸 뒤 오류: " + ex.Message);
                    return "partial_sent";
                }
                return null;
            }
            finally
            {
                // 6. Close what we opened.
                if (ours && !keepOpen)
                {
                    if (uploading > DateTime.Now) job.Uploads.Add(chat, uploading, () => CloseUploadedAsync(kakao, chat, job));
                    else await CloseChatAsync(kakao, chat, log);
                }
                await Task.Delay(300, CancellationToken.None);
            }
        }
        finally
        {
            CloseSearch(kakao, s);
            await job.User.GiveBackAsync();
        }
    }

    /// <summary>Closes a chat whose upload had its time, unless somebody is reading or writing in it by now.</summary>
    /// <returns>False when KakaoTalk would not close it.</returns>
    static async Task<bool> CloseUploadedAsync(KakaoWindow kakao, IntPtr chat, SendSession job)
    {
        if (UserWindow.IsReading(chat) || SendButtonLit(chat) != false)
        {
            job.Log("  사용자가 보고 있거나 입력창이 비었는지 알 수 없어 채팅창을 열어 둠");
            return true;
        }
        job.User.Remember(kakao.ProcessId, kakao.Main);
        bool closed = await CloseChatAsync(kakao, chat, job.Log);
        await job.User.GiveBackAsync();
        return closed;
    }

    /// <summary>Spaces aside, as long as the name and different in one letter only.</summary>
    static bool OneLetterOff(string text, string name)
    {
        string a = string.Concat(text.Where(c => !char.IsWhiteSpace(c))), b = string.Concat(name.Where(c => !char.IsWhiteSpace(c)));
        return a.Length == b.Length && a.Zip(b).Count(pair => pair.First != pair.Second) == 1;
    }

    /// <summary>Empties the friend search and closes it, so the friend list shows again.</summary>
    internal static void CloseSearch(KakaoWindow kakao, double s)
    {
        Native.SetText(kakao.FriendSearchEdit, "");
        FriendListReader.Click(kakao.ContactView, (int)Math.Round(SearchCloseX * s), (int)Math.Round(SearchCloseY * s));
    }

    const int SecondEnterMs = 3000, DoubleClickMs = 6000;

    /// <summary>
    /// Opens the chat with the single search result and returns its window (zero when none opened) and whether it
    /// was opened by this call. Asking more than once is safe: it only opens or brings forward the same chat, and
    /// the caller checks the title before anything is typed.
    /// - 0 s: Enter in the search box. 3 s: Enter again. 6 s: double-click on the result row, the way a person
    ///   opens it. Each only while the chat has not been found.
    /// - 10 s: given up. It was 3 s with a single Enter, too short for a busy PC, and left no trace in the log.
    /// Which window is taken: <see cref="ChatPick"/>.
    /// </summary>
    static async Task<(IntPtr chat, bool openedByUs)> OpenChatAsync(KakaoWindow kakao, string name, bool byName, double s, Action<string> log, CancellationToken ct)
    {
        // KakaoTalk's visible windows, front to back (its main window included).
        List<IntPtr> Stack() => Native.TopLevelWindows(kakao.ProcessId).Where(Native.IsWindowVisible).ToList();
        var stackBefore = Stack();
        bool WasInFront(IntPtr h) => stackBefore.IndexOf(h) == 0 || Native.ActiveWindowOf(kakao.Main) == h;
        // In front now: the active window of KakaoTalk's thread, or the topmost (both, because a program in the
        // background is not always allowed to activate its window). For one that was behind, a window it was
        // behind must still be there: the window above it merely closing does not mean KakaoTalk raised it.
        bool InFront(IntPtr h, bool was)
        {
            var now = Stack();
            bool active = Native.ActiveWindowOf(kakao.Main) == h;
            if (was) return active || now.IndexOf(h) == 0;
            int at = now.IndexOf(h);
            if (at < 0) return false; // closed or hidden between the two looks
            // Minimizing sends a window to the back without hiding it: that is the user's doing, too.
            return stackBefore.TakeWhile(w => w != h).Any(w => !Native.IsIconic(w) && now.IndexOf(w) is var i && i >= 0 && (active || i > at));
        }

        var everything = KakaoWindows(kakao).ToHashSet();
        var before = ChatWindows(kakao).ToDictionary(h => h, WasInFront);
        List<ChatPick.Seen> Look() => ChatWindows(kakao)
            .Select(h => new ChatPick.Seen(h, kakao.Title(h), MessageInput(h) != IntPtr.Zero,
                // A window that was on screen without a title yet is not one we opened.
                IsNew: !everything.Contains(h), before.ContainsKey(h) && InFront(h, before[h]), before.GetValueOrDefault(h))).ToList();

        var tried = new List<string>();
        void Enter() => tried.Add(Native.PressEnter(kakao.FriendSearchEdit) ? "Enter" : "Enter(전달 안 됨, 카카오톡이 관리자 권한일 수 있음)");

        var clock = System.Diagnostics.Stopwatch.StartNew();
        Enter();
        while (true)
        {
            await Task.Delay(100, ct);
            int elapsed = (int)clock.ElapsedMilliseconds;
            var windows = Look();
            if (ChatPick.Choose(windows, name, elapsed, byName) is { } found)
            {
                if (!found.IsNew) log($"  이미 열려 있던 채팅창을 씀 ({elapsed / 1000.0:F1}초, {string.Join(", ", tried)})");
                else if (elapsed >= SecondEnterMs) log($"  채팅창이 {elapsed / 1000.0:F1}초 만에 열림 ({string.Join(", ", tried)})");
                return (found.Window, found.IsNew);
            }
            if (elapsed >= ChatPick.GiveUpMs)
            {
                // Never titles (friends' names), only their length. Every new window is listed, also one that does
                // not look like a chat: "nothing opened" and "opened but not recognised" need different fixes.
                // They are left open: it may be something the user opened.
                var fresh = KakaoWindows(kakao).Where(h => !everything.Contains(h)).Select(h =>
                {
                    var r = Native.WindowRect(h);
                    return $"{Native.RawClassName(h)} 제목 {Native.WindowText(h).Length}자 {r.Width}x{r.Height} 입력창 {(MessageInput(h) != IntPtr.Zero ? "있음" : "없음")}";
                });
                var sameTitle = windows.Where(w => !w.IsNew && KakaoNames.Fits(w.Title, name, byName)).ToList();
                log($"  채팅창을 열지 못함 ({elapsed / 1000.0:F0}초, {string.Join(", ", tried)}): 열려 있던 창 {before.Count}개"
                    + (sameTitle.Count > 1 ? $", 같은 제목의 채팅창이 이미 {sameTitle.Count}개 열려 있어 고를 수 없음"
                        : sameTitle.Count == 1 ? ", 같은 제목의 채팅창이 이미 열려 있지만 카카오톡이 앞으로 가져오지 않아 쓰지 않음" : "")
                    + $", 새 창 [{string.Join("; ", fresh)}]"
                    + $", 메인 창 보임={kakao.MainShown} 친구 탭={kakao.FriendTabSelected} 샌드박스={kakao.Sandboxed}");
                return (IntPtr.Zero, false);
            }
            if (tried.Count == 1 && elapsed >= SecondEnterMs) Enter();
            else if (tried.Count == 2 && elapsed >= DoubleClickMs)
                tried.Add(DoubleClickResult(kakao, s) ? "더블클릭" : "더블클릭 못 함(검색 결과가 한 줄이 아님)");
        }
    }

    /// <summary>Double-clicks the search result beside its picture (the picture itself opens the profile). Only
    /// when exactly one result is drawn right now.</summary>
    static bool DoubleClickResult(KakaoWindow kakao, double s)
    {
        using var list = Capture.Child(kakao.Main, kakao.FriendSearchList);
        if (list is null || FriendListReader.SingleRowName(list, s) is not Point at) return false;
        FriendListReader.Click(kakao.FriendSearchList, at.X, at.Y);
        var lp = Native.MakeLParam(at.X, at.Y);
        Native.PostMessage(kakao.FriendSearchList, Native.WM_LBUTTONDBLCLK, (IntPtr)1, lp);
        Native.PostMessage(kakao.FriendSearchList, Native.WM_LBUTTONUP, IntPtr.Zero, lp);
        return true;
    }

    /// <summary>
    /// A chat the user opened meanwhile. The image-send window may have a box for a caption, too, but it has no title and
    /// belongs to the chat.
    /// </summary>
    static bool IsOtherChat(IntPtr window, IntPtr chat) =>
        MessageInput(window) != IntPtr.Zero && Native.WindowText(window).Length > 0 && Native.GetWindow(window, Native.GW_OWNER) != chat;

    /// <summary>The chat's message box, or zero when the window is not a chat room.</summary>
    static IntPtr MessageInput(IntPtr window) => Native.ChildWindows(window)
        .FirstOrDefault(h => Native.ClassName(h).StartsWith("RICHEDIT", StringComparison.OrdinalIgnoreCase));

    /// <summary>Added to an error code when the whole job should stop (SendService strips it).</summary>
    public const string StopSuffix = "_stop";

    /// <summary>The user stopped the job before anything went out to this person: no result, they stay waiting. Never leaves SendService.</summary>
    public const string Stopped = "stopped";

    /// <summary>
    /// One thing to send besides the text: an image (pasted), or a file or several photos (FilePaths, through the file
    /// window). OneByOne: the photos of a bundle, to paste each when the bundle cannot be sent.
    /// </summary>
    sealed record Pasted(string What, Func<ClipboardImage, bool>? Put, long Size, int MaxUploadWaitMs, IReadOnlyList<string>? FilePaths,
        IReadOnlyList<byte[]>? OneByOne = null);

    static Pasted ImagePaste(byte[] image) => new("이미지", clipboard => clipboard.Put(image), image.Length, 60000, null);
    static Pasted FileItem(string path) => new("파일", null, new FileInfo(path).Length, 120000, new[] { path });
    static Pasted PhotoBundle(IReadOnlyList<string> paths, IReadOnlyList<byte[]> images) =>
        new("사진 묶음", null, images.Sum(image => (long)image.Length), 60000 * images.Count, paths, images);

    /// <summary>
    /// Pastes one image into the chat and sends it from the window KakaoTalk shows for it. Returns null when it
    /// went out (dry-run: when the window appeared and was cancelled), otherwise what went wrong; `unsure`
    /// means it is unknown whether something went out (a window we could not close is left over).
    ///
    /// 1. It goes on the clipboard as a bitmap and Ctrl+V is posted to the chat input only (Native.PostCtrlKey).
    ///    No global key input: a real Ctrl+V could land in whatever program the user is typing in.
    /// 2. The image-send window is found (<see cref="FindSheet"/>), its "전송" button is found on a capture
    ///    and clicked; the window closing means it was sent.
    /// 3. The user's clipboard is put back right away: they may be copying and pasting elsewhere meanwhile.
    /// Files are not pasted: KakaoTalk for Windows ignores a pasted file, even one Explorer copied (checked by
    /// hand on 26.8, 2026-11-24). They go through <see cref="SendFileAsync"/>.
    /// </summary>
    static async Task<(string? problem, bool unsure)> SendPastedAsync(KakaoWindow kakao, IntPtr chat, IntPtr input, Pasted item,
        bool dryRun, SendSession job)
    {
        ClipboardImage? clipboard = null;
        // What the user copied last, also when that was a moment ago.
        bool Put()
        {
            if (clipboard is { Replaced: false }) return true;
            clipboard = ClipboardImage.Save();
            return item.Put!(clipboard);
        }
        try { return await PasteAsync(kakao, chat, input, item, Put, dryRun, job); }
        finally { clipboard?.Restore(); }
    }

    static async Task<(string? problem, bool unsure)> PasteAsync(KakaoWindow kakao, IntPtr chat, IntPtr input, Pasted item,
        Func<bool> put, bool dryRun, SendSession job)
    {
        var log = job.Log;
        var what = item.What;
        var before = KakaoWindows(kakao).ToHashSet();
        // Ctrl+V to the chat input only (WM_PASTE alone opened nothing on KakaoTalk 26.8, 2026-11-24).
        // A large image takes a while to preview.
        var (sheet, refused) = await KeyForWindowAsync(kakao, chat, input, 0x56 /* V */, 8000, put, () => FindSheet(kakao, chat, before), before, "붙여넣은 뒤", job);
        if (refused is not null) return (refused, false);
        if (sheet is not IntPtr window)
        {
            bool leftOpen = !await CloseLeftoversAsync(kakao, chat, before, "붙여넣은 뒤", log);
            // The key may have arrived as a plain "v" ("ㅍ" in Korean input), or the image went into the box as one
            // embedded object. Cleared only when the box now holds exactly one character and the button lit up:
            // anything longer could be a draft drawn late or something the user typed, and is left alone.
            ClearStrayKey(chat, input, log);
            if (leftOpen) return ("붙여넣은 뒤 뜬 창이 닫히지 않음", true);
            return ($"{what} 전송 창이 뜨지 않음", false);
        }
        var rect = Native.WindowRect(window);
        log($"  {what} 창 0x{window:X} {Native.ClassName(window)} 제목 {Native.WindowText(window).Length}자 {rect.Width}x{rect.Height}, 소유 창 0x{Native.GetWindow(window, Native.GW_OWNER):X}");

        if (dryRun)
        {
            await Task.Delay(1000, CancellationToken.None); // time to look at it
            return await CancelSheetAsync(window) ? (null, false) : ($"{what} 창이 닫히지 않음", true);
        }
        var pressed = await PressSheetSendAsync(window, item, log);
        return pressed;
    }

    /// <summary>
    /// Posts Ctrl+key to the message box and waits for the window KakaoTalk opens for it. The chat is usually behind the
    /// program the user works in. Should KakaoTalk not take the key there, the chat is brought to the front for it once
    /// more, and from then on at once (<see cref="SendSession.KeysNeedFront"/>).
    /// </summary>
    /// <param name="prepare">Runs before each key; false when that failed.</param>
    /// <returns>The window, or null when none came. Refused: the key was not sent at all, and why.</returns>
    static async Task<(IntPtr? window, string? refused)> KeyForWindowAsync(KakaoWindow kakao, IntPtr chat, IntPtr input, byte key, int timeoutMs,
        Func<bool> prepare, Func<IntPtr?> find, HashSet<IntPtr> before, string when, SendSession job)
    {
        for (int attempt = 0; ; attempt++)
        {
            if (!prepare()) return (null, "클립보드에 이미지를 넣지 못함");
            if (attempt > 0 || job.KeysNeedFront)
            {
                Native.ToFront(chat);
                await Task.Delay(150, CancellationToken.None);
                if (!prepare()) return (null, "클립보드에 이미지를 넣지 못함"); // the user may have copied something just now
            }
            bool inFront = Native.GetForegroundWindow() == chat;
            // false: nothing was sent. null (did not finish in time): it may still arrive, so watch for the window as usual.
            var posted = Native.PostCtrlKey(input, key);
            // At once: what the user types while the window comes up would go into this chat.
            await job.User.GiveBackAsync();
            if (posted == false) return (null, "카카오톡에 키를 보내지 못함");
            var window = await WaitForAsync<IntPtr>(timeoutMs, find);
            await job.User.GiveBackAsync();
            if (window is not null)
            {
                if (attempt > 0) job.KeysNeedFront = true;
                return (window, null);
            }
            if (attempt > 0 || inFront) return (null, null);
            job.Log("  채팅창이 뒤에 있을 때 키가 먹지 않아 앞으로 가져와 다시 누름");
            if (!await CloseLeftoversAsync(kakao, chat, before, when, job.Log)) return (null, null);
            ClearStrayKey(chat, input, job.Log);
        }
    }

    /// <summary>
    /// Sends one file, or several photos at once, through KakaoTalk's own file window: Ctrl+T in a chat opens a standard Windows "열기"
    /// dialog owned by the chat (KakaoTalk 26.8, 2026-11-24: #32770, 파일 이름 box = Edit in combo 1148,
    /// 열기 = button 1). The file's full path goes into the 파일 이름 box and 열기 is pressed, all by window
    /// messages, so nothing depends on where the dialog sits or which folder it shows. Dry-run fills the box
    /// and cancels, so it checks everything up to the moment the file would be chosen.
    ///
    /// Nothing can go out before 열기, so every failure until then is a plain failure. After 열기 KakaoTalk
    /// either sends at once or asks in a window over the chat, whose "전송" is pressed like the image window's
    /// (only after its label reads 전송). A window after 열기 that is not recognised leaves the outcome unknown.
    /// </summary>
    static async Task<(string? problem, bool unsure)> SendFileAsync(KakaoWindow kakao, IntPtr chat, IntPtr input, Pasted item,
        bool dryRun, SendSession job)
    {
        var log = job.Log;
        var path = SendSession.FileNames(item.FilePaths!);
        int count = item.FilePaths!.Count;
        var before = KakaoWindows(kakao).ToHashSet();
        IntPtr? FindDialog() => KakaoWindows(kakao)
            .Where(h => !before.Contains(h) && Native.ClassName(h) == "#32770" && Native.GetWindow(h, Native.GW_OWNER) == chat)
            .Select(h => (IntPtr?)h).FirstOrDefault();

        var (opened, refused) = await KeyForWindowAsync(kakao, chat, input, 0x54 /* T */, 5000, () => true, FindDialog, before, "파일 보내기 키 뒤", job);
        if (refused is not null) return (refused, false);
        if (opened is not IntPtr dialog)
        {
            bool leftOpen = !await CloseLeftoversAsync(kakao, chat, before, "파일 보내기 키 뒤", log);
            ClearStrayKey(chat, input, log); // a "t" ("ㅅ") typed instead
            return ("파일 선택 창이 뜨지 않음", leftOpen);
        }
        var dialogRect = Native.WindowRect(dialog);
        log($"  파일 선택 창 0x{dialog:X} {dialogRect.Width}x{dialogRect.Height}");

        // From here on the dialog is always closed one way or another: one left open with our path in it could
        // be sent by a stray Enter, so a dialog that will not close leaves the outcome unknown.
        var nameBox = FileNameBox(dialog);
        if (nameBox == IntPtr.Zero) return ("파일 선택 창의 파일 이름 칸을 찾지 못함", !await CancelSheetAsync(dialog));
        Native.SetText(nameBox, path);
        await Task.Delay(200, CancellationToken.None);
        if (Native.GetText(nameBox) != path) return ("파일 이름 칸에 경로가 들어가지 않음", !await CancelSheetAsync(dialog));
        var open = Native.ChildWindows(dialog).FirstOrDefault(h =>
            Native.GetParent(h) == dialog && Native.GetDlgCtrlID(h) == Native.IDOK && Native.ClassName(h) == "Button");
        if (open == IntPtr.Zero) return ("파일 선택 창의 열기 버튼을 찾지 못함", !await CancelSheetAsync(dialog));

        if (dryRun)
        {
            log("  [dry-run] 파일 이름 칸에 경로를 넣기까지만 하고 취소");
            await Task.Delay(1000, CancellationToken.None); // time to look at it
            return await CancelSheetAsync(dialog) ? (null, false) : ("파일 선택 창이 닫히지 않음", true);
        }

        // 열기 = the dialog's IDOK, sent as the button's click notification (works while the dialog is not active).
        var beforeOpen = KakaoWindows(kakao).ToHashSet();
        Native.PostMessage(dialog, Native.WM_COMMAND, (IntPtr)Native.IDOK, open);
        log("  파일 선택 창에서 열기 누름");

        // KakaoTalk checks the file and shows its "파일 전송" window (KakaoTalk 26.8, 2026-11-24: EVA_Window,
        // 300x207 for one file, owned by the chat, or by the 열기 window while that is still open). Nothing has
        // gone out yet.
        IntPtr? FindFileSheet() => KakaoWindows(kakao)
            .Where(h => !beforeOpen.Contains(h) && h != dialog && h != chat)
            .Where(h => Native.GetWindow(h, Native.GW_OWNER) is var owner && (owner == chat || owner == dialog))
            .Select(h => (IntPtr?)h).FirstOrDefault();
        var sheet = await WaitForAsync<IntPtr>(8000 + (count - 1) * 500, FindFileSheet);
        bool DialogOpen() => Native.IsWindow(dialog) && Native.IsWindowVisible(dialog);
        // A Windows message box from the 열기 window itself (#32770 it owns, e.g. "경로가 없습니다"): it refused
        // the path, so nothing was chosen and nothing went out.
        if (sheet is IntPtr box && Native.ClassName(box) == "#32770" && Native.GetWindow(box, Native.GW_OWNER) == dialog)
        {
            log($"  파일 선택 창이 오류 창을 띄움 0x{box:X} {Native.WindowRect(box).Width}x{Native.WindowRect(box).Height} → 닫음");
            Native.PostMessage(box, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            await WaitForAsync(3000, () => Native.IsWindow(box) && Native.IsWindowVisible(box) ? null : (bool?)true);
            return ("파일 선택 창이 파일 경로를 받지 않음", !await CancelSheetAsync(dialog));
        }
        if (sheet is not IntPtr window)
        {
            var closed = await CloseLeftoversAsync(kakao, chat, beforeOpen, "열기 뒤", log);
            // The dialog still open: it did not take the path, so nothing was chosen and nothing went out.
            // Several photos are sent one by one after a plain failure, so there it must be certain: the 열기 window may
            // have closed because KakaoTalk took them after all, late, and its question may still come.
            if (DialogOpen()) return ("열기를 눌러도 파일 선택 창이 남음 (파일을 받지 않음)", !(await CancelSheetAsync(dialog) && closed) || count > 1);
            // KakaoTalk has always asked first: no window at all leaves it unknown whether it sent at once.
            return ("열기 뒤 파일 전송 창이 뜨지 않음", true);
        }
        var rect = Native.WindowRect(window);
        log($"  파일 전송 창 0x{window:X} {Native.ClassName(window)} {rect.Width}x{rect.Height}, 소유 창 {(Native.GetWindow(window, Native.GW_OWNER) == chat ? "채팅창" : "파일 선택 창")}");
        await job.User.GiveBackAsync();
        var (problem, unsure) = await PressFileSheetAsync(window, count, log);
        // The 열기 window goes away with the 파일 전송 window; if it stays, it is cancelled (our path is in it).
        if (await WaitForAsync(3000, () => DialogOpen() ? null : (bool?)true) is null && !await CancelSheetAsync(dialog))
            return (problem ?? "파일 선택 창이 닫히지 않음", true);
        return (problem, unsure);
    }

    /// <summary>The send button's label without spaces: "전송", or "3개 전송" for several.</summary>
    static readonly System.Text.RegularExpressions.Regex SheetSend = new(@"^(\d+개)?(전송|보내기)$");

    /// <summary>
    /// KakaoTalk's "파일 전송" window: read with Windows OCR. "전송 불가" (e.g. "열 수 없는 파일") means KakaoTalk
    /// refused the file: closed, nothing went out. Otherwise the word "전송" (or "보내기") standing alone is the
    /// button (the title "파일 전송" and "전송 가능 1" are longer), clicked; the window closing means it was sent.
    /// OCR text is never logged: it holds the file's name.
    /// Several photos (count) are sent one by one after a plain failure. So a window closed here that did not say it is the
    /// "파일 전송" window leaves the outcome unknown: the real one may still come and be taken for a single photo's.
    /// </summary>
    static async Task<(string? problem, bool unsure)> PressFileSheetAsync(IntPtr window, int count, Action<string> log)
    {
        async Task<bool> Close()
        {
            Native.PostMessage(window, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            return await WaitForAsync(3000, () => Native.IsWindow(window) && Native.IsWindowVisible(window) ? null : (bool?)true) is not null;
        }
        static string Plain(string s) => s.Replace(" ", "");

        List<OcrLine> words = new(), lines = new();
        Rectangle capture = Rectangle.Empty;
        for (int attempt = 0; attempt < 4; attempt++)
        {
            await Task.Delay(400, CancellationToken.None); // drawn a moment after it appears
            try
            {
                using var img = Capture.Window(window);
                if (img is null) continue;
                capture = new Rectangle(Point.Empty, img.Size);
                lines = await Ocr.RecognizeAsync(img, 2f);
                words = await Ocr.RecognizeWordsAsync(img, 2f);
            }
            catch (Exception ex) { log("  파일 전송 창 글자를 읽지 못함: " + ex.Message); }
            if (lines.Count > 0) break;
        }
        if (lines.Count == 0) return ("파일 전송 창의 글자를 읽지 못함", !await Close() || count > 1);
        if (lines.Any(l => Plain(l.Text).Contains("전송불가") || Plain(l.Text).Contains("열수없")))
        {
            log("  카카오톡이 파일을 받지 않음 (전송 불가)");
            return ("카카오톡이 파일을 받지 않음 (열 수 없는 파일 등)", !await Close());
        }
        // Several photos: KakaoTalk may offer to bundle them. Only whether it says so, for the log.
        if (lines.Any(l => Plain(l.Text).Contains("묶"))) log("  파일 전송 창에 묶어 보내기 글자가 있음");
        // The button sits in the lower part; a word "전송" alone there (never one that also says 취소/확인/닫기).
        // "보내기" of a "묶어 보내기" box is not the button.
        var bundling = lines.Where(l => Plain(l.Text).Contains("묶")).ToList();
        var button = words.Concat(lines)
            .Where(w => w.Bounds.Top > capture.Height / 3 && SheetSend.IsMatch(Plain(w.Text)))
            .Where(w => Plain(w.Text).EndsWith("전송") || !bundling.Any(l => l.Bounds.IntersectsWith(w.Bounds)))
            .OrderByDescending(w => Plain(w.Text).EndsWith("전송")).ThenByDescending(w => w.Bounds.Top).FirstOrDefault();
        if (button is null)
        {
            log($"  파일 전송 창에서 전송 버튼 글자를 찾지 못함 (읽은 줄 {lines.Count}개)");
            return ("파일 전송 창의 전송 버튼을 찾지 못함", !await Close() || count > 1 && !lines.Any(l => Plain(l.Text).Contains("파일전송")));
        }
        var rect = Native.WindowRect(window);
        var pt = new Native.POINT { X = rect.Left + button.Bounds.Left + button.Bounds.Width / 2, Y = rect.Top + button.Bounds.Top + button.Bounds.Height / 2 };
        Native.ScreenToClient(window, ref pt);
        log($"  파일 전송 버튼 {pt.X},{pt.Y}");
        FriendListReader.Click(window, pt.X, pt.Y);
        if (await WaitForAsync(8000 + (count - 1) * 500, () => Native.IsWindow(window) && Native.IsWindowVisible(window) ? null : (bool?)true) is null)
        {
            // Still open after the click: it may still have sent (closing late), so the outcome is unknown.
            await Close();
            return ("전송 버튼을 눌러도 파일 전송 창이 남음", true);
        }
        return (null, false);
    }

    /// <summary>The 파일 이름 box of a Windows open dialog: the Edit in combo 1148 (Vista style), else Edit 1152 (old style).</summary>
    internal static IntPtr FileNameBox(IntPtr dialog)
    {
        var all = Native.ChildWindows(dialog);
        var combo = all.FirstOrDefault(h => Native.GetParent(h) == dialog && Native.GetDlgCtrlID(h) == 1148 && Native.ClassName(h) == "ComboBoxEx32");
        if (combo != IntPtr.Zero)
            return Native.ChildWindows(combo).FirstOrDefault(h => Native.ClassName(h) == "Edit");
        return all.FirstOrDefault(h => Native.GetParent(h) == dialog && Native.GetDlgCtrlID(h) == 1152 && Native.ClassName(h) == "Edit");
    }

    /// <summary>
    /// The window KakaoTalk shows to send an image or file: a new window owned by this chat, or else the only new
    /// window, sitting over the chat and big enough for a preview (a message notification pops up small, at the
    /// screen corner), so a notification popping up meanwhile is not clicked.
    /// </summary>
    static IntPtr? FindSheet(KakaoWindow kakao, IntPtr chat, HashSet<IntPtr> before)
    {
        var fresh = KakaoWindows(kakao).Where(h => !before.Contains(h) && h != chat && !IsOtherChat(h, chat)).ToList();
        var owned = fresh.Where(h => Native.GetWindow(h, Native.GW_OWNER) == chat).ToList();
        if (owned.Count == 1) return owned[0];
        if (owned.Count > 1 || fresh.Count != 1) return null;
        var r = Native.WindowRect(fresh[0]);
        var chatRect = Native.WindowRect(chat);
        var center = new Point(r.Left + r.Width / 2, r.Top + r.Height / 2);
        return chatRect.Contains(center) && r.Width >= 200 && r.Height >= 150 ? fresh[0] : null;
    }

    /// <summary>
    /// Closes every window that appeared since `before`, except chats, which the user opened (one we did not recognise must not stay open for a stray
    /// Enter to answer; closing a notification does no harm). False if one stays open.
    /// </summary>
    static async Task<bool> CloseLeftoversAsync(KakaoWindow kakao, IntPtr chat, HashSet<IntPtr> before, string when, Action<string> log)
    {
        var leftovers = KakaoWindows(kakao).Where(h => !before.Contains(h) && h != chat && !IsOtherChat(h, chat)).ToList();
        foreach (var h in leftovers)
        {
            var r = Native.WindowRect(h);
            log($"  {when} 뜬 창 0x{h:X} {Native.ClassName(h)} 제목 {Native.WindowText(h).Length}자 {r.Width}x{r.Height}, 소유 창 0x{Native.GetWindow(h, Native.GW_OWNER):X} → 닫음");
            Native.PostMessage(h, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        }
        return leftovers.Count == 0
            || await WaitForAsync(3000, () => leftovers.Any(h => Native.IsWindow(h) && Native.IsWindowVisible(h)) ? null : (bool?)true) is not null;
    }

    /// <summary>A posted Ctrl+key that arrived as a plain letter: one character with the button lit is ours and is cleared.</summary>
    static void ClearStrayKey(IntPtr chat, IntPtr input, Action<string> log)
    {
        if (SendButtonLit(chat) != true) return;
        if (Native.GetText(input).Length == 1)
        {
            log("  키가 입력창에 글자로 들어가 지움");
            Native.ClearText(input);
        }
        else log("  입력창에 글이 있어 그대로 둠");
    }

    /// <summary>
    /// Presses "전송" in the image-send window; the window closing means it was sent.
    /// </summary>
    static async Task<(string? problem, bool unsure)> PressSheetSendAsync(IntPtr window, Pasted item, Action<string> log)
    {
        var what = item.What;
        Point? button = null;
        for (int i = 0; i < 10 && button is null; i++)
        {
            button = FindSheetSendButton(window);
            if (button is null) await Task.Delay(150, CancellationToken.None);
        }
        if (button is not Point click)
            return ($"{what} 창의 전송 버튼을 찾지 못함", !await CancelSheetAsync(window));
        log($"  {what} 전송 버튼 {click.X},{click.Y}");
        FriendListReader.Click(window, click.X, click.Y);
        if (await WaitForAsync(8000, () => Native.IsWindow(window) && Native.IsWindowVisible(window) ? null : (bool?)true) is null)
        {
            // Still open after the click. Cancel so it does not stay for a stray Enter to send, but the click may
            // already have sent it (KakaoTalk closing the window late), so the outcome is unknown either way.
            await CancelSheetAsync(window);
            return ($"전송 버튼을 눌러도 {what} 창이 남음", true);
        }
        return (null, false);
    }

    /// <summary>Closes the image-send window without sending (its own close = 취소). False if it stays open.</summary>
    internal static async Task<bool> CancelSheetAsync(IntPtr sheet)
    {
        Native.PostMessage(sheet, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        return await WaitForAsync(3000, () => Native.IsWindow(sheet) && Native.IsWindowVisible(sheet) ? null : (bool?)true) is not null;
    }

    /// <summary>
    /// Closes a chat this run opened. If KakaoTalk asks something instead (while an image still uploads it asks
    /// whether to close anyway, which would drop the image), the question is left alone and the chat stays
    /// open: answering it wrongly could lose the image, and an open chat does no harm.
    /// </summary>
    /// <returns>False when it stayed open.</returns>
    static async Task<bool> CloseChatAsync(KakaoWindow kakao, IntPtr chat, Action<string> log)
    {
        // Taken once: a question that shows up late is still new on the next attempt.
        var before = KakaoWindows(kakao).ToHashSet();
        for (int attempt = 0; attempt < 3; attempt++)
        {
            if (!Native.IsWindow(chat) || !Native.IsWindowVisible(chat)) return true;
            Native.PostMessage(chat, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            if (await WaitForAsync(3000, () => Native.IsWindow(chat) && Native.IsWindowVisible(chat) ? null : (bool?)true) is not null) return true;
            if (KakaoWindows(kakao).FirstOrDefault(h => !before.Contains(h) && h != chat) is var question && question != IntPtr.Zero)
            {
                log($"  채팅창을 닫으려 하자 창이 뜸 0x{question:X} {Native.ClassName(question)} 제목 {Native.WindowText(question).Length}자 → 건드리지 않고 채팅창을 열어 둠");
                return false;
            }
            await Task.Delay(3000, CancellationToken.None);
        }
        log("  채팅창이 닫히지 않아 열어 둠");
        return false;
    }

    internal static async Task<T?> WaitForAsync<T>(int timeoutMs, Func<T?> probe) where T : struct
    {
        var deadline = DateTime.Now.AddMilliseconds(timeoutMs);
        while (true)
        {
            if (probe() is T value) return value;
            if (DateTime.Now >= deadline) return null;
            await Task.Delay(150, CancellationToken.None);
        }
    }

    /// <summary>
    /// The "전송" button of the image-send window, as a point in its client coordinates.
    ///
    /// KakaoTalk 26.8 on Windows ("클립보드 이미지 전송", seen 2026-11-24): a white bar along the bottom under a
    /// thin grey line, with the dark label "전송" in its middle. The line is looked for upwards from the bottom
    /// (the caption box's underline sits higher, above the preview's bottom edge), then the label's dark
    /// pixels between that line and the bottom; their middle is clicked. A label that is not roughly
    /// centred, or not the size of two characters, is not taken.
    /// A solid yellow button (other versions, like the chat's own 전송) is accepted too.
    /// </summary>
    static Point? FindSheetSendButton(IntPtr sheet)
    {
        using var img = Capture.Window(sheet);
        if (img is null) return null;
        var s = Native.GetDpiForWindow(sheet) / 96.0;
        var found = YellowButton(img, s) ?? LabelUnderLine(img, s);
        if (found is not Point at) return null;
        var rect = Native.WindowRect(sheet);
        var pt = new Native.POINT { X = rect.Left + at.X, Y = rect.Top + at.Y };
        Native.ScreenToClient(sheet, ref pt);
        return new Point(pt.X, pt.Y);
    }

    static int Luminance(Color c) => (c.R * 299 + c.G * 587 + c.B * 114) / 1000;

    /// <summary>A mostly filled KakaoTalk-yellow area in the lower part (yellow in the preview is scattered).</summary>
    static Point? YellowButton(Bitmap img, double s)
    {
        int from = Math.Max(0, img.Height - (int)(90 * s));
        int left = int.MaxValue, right = -1, top = int.MaxValue, bottom = -1, count = 0;
        for (int y = from; y < img.Height; y++)
            for (int x = 0; x < img.Width; x++)
            {
                var c = img.GetPixel(x, y);
                if (c.R < 230 || c.G < 190 || c.B > 90) continue; // KakaoTalk yellow (#FEE500)
                count++;
                left = Math.Min(left, x); right = Math.Max(right, x);
                top = Math.Min(top, y); bottom = Math.Max(bottom, y);
            }
        if (right < 0 || right - left < 30 * s || bottom - top < 15 * s) return null;
        if (count < (right - left + 1) * (bottom - top + 1) * 0.6) return null;
        return new Point((left + right) / 2, (top + bottom) / 2);
    }

    /// <summary>The dark label in the white bar under the lowest full-width grey line (see FindSheetSendButton).</summary>
    static Point? LabelUnderLine(Bitmap img, double s)
    {
        int w = img.Width, h = img.Height;
        if (w < 100 || h < 100) return null;
        int? line = null;
        for (int y = h - (int)(25 * s); y > h - (int)(120 * s) && y > 0; y--)
        {
            int grey = 0, n = 0;
            for (int x = w / 10; x < w * 9 / 10; x += 2, n++)
            {
                int lum = Luminance(img.GetPixel(x, y));
                if (lum >= 190 && lum <= 248) grey++;
            }
            if (grey >= n * 0.9) { line = y; break; }
        }
        if (line is not int lineY) return null;

        int left = int.MaxValue, right = -1, top = int.MaxValue, bottom = -1;
        for (int y = lineY + (int)(3 * s); y < h - (int)(4 * s); y++)
        {
            int dark = 0;
            for (int x = w / 4; x < w * 3 / 4; x++)
            {
                if (Luminance(img.GetPixel(x, y)) >= 140) continue;
                dark++;
                left = Math.Min(left, x); right = Math.Max(right, x);
                top = Math.Min(top, y); bottom = Math.Max(bottom, y);
            }
            if (dark > w / 4) return null; // a dark band (window edge or shadow), not a label
        }
        if (right < 0) return null;
        int labelWidth = right - left + 1, labelHeight = bottom - top + 1, middle = (left + right) / 2;
        if (labelWidth < 12 * s || labelWidth > 80 * s || labelHeight < 6 * s || labelHeight > 30 * s) return null;
        if (Math.Abs(middle - w / 2) > w / 5) return null;
        return new Point(middle, (top + bottom) / 2);
    }

    /// <summary>Visible KakaoTalk top-level windows other than the main window (chats, popups).</summary>
    static List<IntPtr> KakaoWindows(KakaoWindow kakao) =>
        Native.TopLevelWindows(kakao.ProcessId).Where(h => h != kakao.Main && Native.IsWindowVisible(h)).ToList();

    /// <summary>Whether the chat's "전송" button is lit (its input holds text); null when the chat cannot be captured.</summary>
    static bool? SendButtonLit(IntPtr chat)
    {
        using var img = Capture.Window(chat);
        if (img is null || Capture.NonBlackRatio(img) < 0.05) return null;
        return FindSendButton(chat, img) is not null; // the same capture, so the two checks cannot disagree
    }

    /// <summary>
    /// Finds the yellow "전송" button in the bottom bar of a chat window and returns a point on its label,
    /// in the chat window's client coordinates. The yellow area also holds the "▾" send-options button on
    /// its right, so the point is at a third of the yellow width, well left of it.
    /// </summary>
    static Point? FindSendButton(IntPtr chat)
    {
        using var img = Capture.Window(chat);
        return img is null ? null : FindSendButton(chat, img);
    }

    static Point? FindSendButton(IntPtr chat, Bitmap img)
    {
        var s = Native.GetDpiForWindow(chat) / 96.0;
        int bottomBar = (int)(70 * s);
        int left = int.MaxValue, right = -1, top = int.MaxValue, bottom = -1;
        for (int y = Math.Max(0, img.Height - bottomBar); y < img.Height; y++)
            for (int x = img.Width / 2; x < img.Width; x++)
            {
                var c = img.GetPixel(x, y);
                if (c.R < 230 || c.G < 190 || c.B > 90) continue; // KakaoTalk yellow (#FEE500)
                left = Math.Min(left, x); right = Math.Max(right, x);
                top = Math.Min(top, y); bottom = Math.Max(bottom, y);
            }
        if (right < 0 || right - left < 30 * s || bottom - top < 15 * s) return null;

        // Window capture coordinates → client coordinates.
        var rect = Native.WindowRect(chat);
        var pt = new Native.POINT { X = rect.Left + left + (right - left) / 3, Y = rect.Top + (top + bottom) / 2 };
        Native.ScreenToClient(chat, ref pt);
        return new Point(pt.X, pt.Y);
    }

    /// <summary>
    /// Dry-run aid: saves the chat window from the input box down (no conversation above it) to
    /// %LOCALAPPDATA%\NineTalkDaemon\chat-input.png, with the rects in the log, to check the send button.
    /// </summary>
    static void SaveInputArea(IntPtr chat, IntPtr input, Action<string> log)
    {
        var chatRect = Native.WindowRect(chat);
        var inputRect = Native.WindowRect(input);
        log($"  채팅창 {chatRect}, 입력창 {inputRect}");
        using var full = Capture.Window(chat);
        if (full is null) return;
        int top = Math.Max(0, inputRect.Top - chatRect.Top - 8);
        using var area = full.Clone(new Rectangle(0, top, full.Width, full.Height - top), full.PixelFormat);
        var path = Path.Combine(Path.GetDirectoryName(FriendSync.LogPath)!, "chat-input.png");
        area.Save(path, System.Drawing.Imaging.ImageFormat.Png);
        log($"  입력 영역 캡처: {path} (y {top}부터)");
    }

    /// <summary>Visible KakaoTalk top-level windows other than the main window (chat rooms).</summary>
    static List<IntPtr> ChatWindows(KakaoWindow kakao) =>
        Native.TopLevelWindows(kakao.ProcessId)
            .Where(h => h != kakao.Main && Native.IsWindowVisible(h) && Native.ClassName(h).StartsWith("EVA_Window") && Native.WindowText(h).Length > 0)
            .ToList();

    static async Task<int> CountSearchRowsAsync(KakaoWindow kakao, double s, CancellationToken ct)
    {
        Bitmap? previous = null;
        try
        {
            for (int i = 0; i < 8; i++)
            {
                var current = Capture.Child(kakao.Main, kakao.FriendSearchList)
                    ?? throw new InvalidOperationException("친구 검색 결과를 캡처하지 못했습니다.");
                if (previous is not null && FriendListReader.SamePixels(previous, current))
                {
                    previous.Dispose();
                    previous = current;
                    break;
                }
                previous?.Dispose();
                previous = current;
                await Task.Delay(100, ct);
            }
            return FriendListReader.CountRows(previous!, s);
        }
        finally { previous?.Dispose(); }
    }
}
