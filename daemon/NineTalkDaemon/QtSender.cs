using System.Diagnostics;
using System.Text.RegularExpressions;
using System.Windows.Automation;

namespace NineTalkDaemon;

/// <summary>
/// Sends text through the new KakaoTalk (<see cref="QtKakao"/>). Same rules as <see cref="KakaoSender"/>, but names,
/// titles and the message box are read as text instead of off a picture:
/// 1. The name goes into the search; exactly one friend with that name may be there, else not_found / duplicate_name.
/// 2. That row is double-clicked, and the chat window's title must be the name, else room_mismatch.
/// 3. The message box must be empty (a draft is never touched), the text is put in and read back.
/// 4. "전송" is pressed; the box emptying confirms it. The chat is closed if it was opened here.
///
/// Photos and files are not sent yet (SendService refuses such a job).
/// How KakaoTalk takes text, clicks and double clicks as window messages was learned from
/// github.com/mororii/KakaoTalkUI-MCP (MIT); no code was copied.
/// </summary>
sealed class QtSender(QtKakao start, Action<string> log)
{
    static readonly CancellationToken Never = CancellationToken.None;
    static readonly Regex SendName = new(@"^(전송|보내기|Send)(\([A-Za-z]\))?$", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    static readonly Condition RowKinds = new OrCondition(
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem),
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button)); // the headings

    readonly uint processId = start.ProcessId;
    QtKakao kakao = start;
    bool wasIconic;
    IntPtr userWindow;

    public async Task BeginAsync(CancellationToken ct)
    {
        kakao = await kakao.OpenAsync(log, ct);
        wasIconic = Native.IsIconic(kakao.Main);
    }

    /// <summary>Still the same KakaoTalk, signed in and unlocked. Asked again when it gave no clear answer: it may be busy.</summary>
    public async Task<bool> ReadyAsync()
    {
        for (int i = 0; ; i++)
        {
            var state = QtKakao.Detect(out var now, fresh: true);
            if (state == KakaoState.Ready && now is not null)
            {
                if (now.ProcessId != processId) return false;
                kakao = now;
                return true;
            }
            if (i >= 3 || state is KakaoState.Locked or KakaoState.MultipleKakao) return false;
            await Task.Delay(700);
        }
    }

    public void End()
    {
        if (wasIconic) Native.ShowWindow(kakao.Main, Native.SW_SHOWMINNOACTIVE);
    }

    /// <summary>Returns null when the text went out (dry-run: would have), otherwise an error code.</summary>
    public async Task<string?> SendOneAsync(string name, string text, bool dryRun)
    {
        text = text.Replace("\r\n", "\n").Replace('\r', '\n');
        kakao = await kakao.OpenAsync(log, Never);
        userWindow = Native.GetForegroundWindow();
        // Minimized: nothing to click. Maximized: rows that come in by scrolling are not reported (QtKakao.Nudge).
        // Twice, because a minimized window may come back maximized.
        for (int i = 0; i < 2 && (Native.IsIconic(kakao.Main) || Native.IsZoomed(kakao.Main)); i++)
        {
            Native.ShowWindow(kakao.Main, Native.SW_SHOWNOACTIVATE);
            await Task.Delay(500);
        }
        if (Native.IsZoomed(kakao.Main)) throw new InvalidOperationException("카카오톡 창이 최대화되어 있습니다. 원래 크기로 줄인 뒤 다시 시도해 주세요.");
        try
        {
            if (await SearchAsync(name) is string problem) return problem;
            var (chat, openedByUs) = await OpenChatAsync(name);
            return chat == IntPtr.Zero ? "send_failed" : await SendInAsync(chat, openedByUs, name, text, dryRun);
        }
        finally
        {
            // Never in the way of the result: the next recipient closes it again.
            try { await QtFriendReader.CloseSearchAsync(kakao, Never); }
            catch (Exception ex) { log("  검색창을 닫지 못함: " + ex.Message); }
            await GiveBackAsync();
        }
    }

    /// <summary>
    /// KakaoTalk puts a chat it opens in front of the program the user is in, whose typing would then go into that
    /// chat (Enter would even send it). Puts the user's window back in front, unless that was KakaoTalk itself.
    /// </summary>
    async Task GiveBackAsync()
    {
        bool IsKakao(IntPtr window) { Native.GetWindowThreadProcessId(window, out var pid); return pid == processId; }
        if (userWindow == IntPtr.Zero || !Native.IsWindow(userWindow) || IsKakao(userWindow) || !IsKakao(Native.GetForegroundWindow())) return;
        await Task.Delay(60); // not in the middle of KakaoTalk's own switch: the user's window would be in front but deaf
        Native.ToFront(userWindow);
    }

    // ---- finding the friend ------------------------------------------------

    async Task<AutomationElement> OpenSearchAsync()
    {
        await QtFriendReader.CloseSearchAsync(kakao, Never);
        // On the chat tab the same button searches the chats.
        if (QtFriendReader.FindList(kakao) is null) await QtFriendReader.OpenFriendTabAsync(kakao, Never);
        var button = QtFriendReader.SearchButton(kakao) ?? throw new InvalidOperationException("카카오톡 검색 단추를 찾지 못했습니다.");
        kakao.Click(button.Box);
        for (int i = 0; i < 25; i++)
        {
            await Task.Delay(150);
            if (QtFriendReader.SearchField(kakao) is { } field) return field.Element;
            if (i == 10 && QtFriendReader.SearchButton(kakao) is { } again) Press(again.Element);
        }
        throw new InvalidOperationException("카카오톡 검색창을 열지 못했습니다.");
    }

    /// <summary>One row of the search results. View: the part of the screen the list shows its rows in.</summary>
    readonly record struct Found(QtRow Row, Rectangle Box, Rectangle View);

    /// <summary>Friends, chats and headings whose middle can be clicked now, top first.</summary>
    List<Found> Look()
    {
        var window = Native.WindowRect(kakao.Main);
        var lists = kakao.Shown(ControlType.List).Select(item => item.Box).ToList();
        return QtKakao.Find(kakao.Root(), RowKinds)
            .Where(item => item.Shown && item.Box is { Width: > 0, Height: > 0 })
            .Select(item => (item.Type, Found: new Found(new QtRow(item.Class, item.Name, item.Box.Top - window.Top, item.Box.Height), item.Box,
                // Not the window: below the list is an advertisement, and a row half behind it must not be clicked there.
                lists.FirstOrDefault(list => list.Contains(Middle(item.Box))))))
            .Where(item => !item.Found.View.IsEmpty && (item.Type == ControlType.ListItem || item.Found.Row.IsHeader))
            .Select(item => item.Found).OrderBy(found => found.Row.Top).ToList();
    }

    static Point Middle(Rectangle box) => new(box.Left + box.Width / 2, box.Top + box.Height / 2);

    static bool IsMatch(QtRow row, string name) => row.IsFriend && KakaoNames.Same(QtFriendWalk.NameOf(row.Text), name);

    static List<Found> Matches(List<Found> rows, string name) => rows.Where(found => IsMatch(found.Row, name)).ToList();

    static bool SameRows(List<Found> a, List<Found> b) => a.Select(found => found.Row).SequenceEqual(b.Select(found => found.Row));

    /// <summary>Searches for the name and leaves its row on screen. Returns the error code when it is not exactly one friend.</summary>
    async Task<string?> SearchAsync(string name)
    {
        var field = await OpenSearchAsync();
        // An open search may show recent searches before anything is typed.
        var before = Look();
        bool type = Native.GetForegroundWindow() != kakao.Main;
        for (int round = 0; round < 2; round++)
        {
            if (round > 0)
            {
                // Nothing at all came up: perhaps KakaoTalk did not notice the name. Once more, put in the other way.
                field = await OpenSearchAsync();
                type = !type;
            }
            if (ValueOf(field).Length > 0) SetValue(field, ""); // what was searched for last
            await EnterAsync(kakao.Main, field, name, type);
            if (ValueOf(field) != name) throw new InvalidOperationException("카카오톡 검색창에 이름이 들어가지 않았습니다.");
            var (people, rows) = await ResultsAsync(name, before);
            log($"  검색 결과: 이 이름의 친구 {people}명 ({string.Join(", ", rows.GroupBy(found => found.Row.Kind).Select(g => $"{g.Key} {g.Count()}"))})");
            if (people > 0) return people == 1 ? null : "duplicate_name";
            if (rows.Count > 0 && !SameRows(rows, before)) break; // the search works, the friend is not there
        }
        return "not_found";
    }

    /// <summary>Waits for the results, looks through all friends among them and leaves the name's row on screen.</summary>
    async Task<(int People, List<Found> Rows)> ResultsAsync(string name, List<Found> before)
    {
        var clock = Stopwatch.StartNew();
        var rows = new List<Found>();
        int same = 0;
        while (clock.ElapsedMilliseconds < 7000)
        {
            await Task.Delay(150);
            var next = Look();
            same = SameRows(next, rows) ? same + 1 : 0;
            rows = next;
            // Results arrive in parts: taken once nothing changed for a moment. The same rows as before the name
            // was typed may still be the old ones, and an empty list may still fill up, so both get longer.
            bool sure = Matches(rows, name).Count > 0 && !SameRows(rows, before);
            if (same >= 3 && clock.ElapsedMilliseconds >= (sure ? 700 : 2500)) break;
        }

        if (rows.Count > 0) rows = await SettledAsync();

        // Down until the friends are over or the list ends: chats may be listed above the friends, and a second
        // friend with this name may be out of sight.
        var all = rows.Select(found => found.Row).ToList(); // where they would be had the list not been scrolled
        int moved = 0, pages = 0;
        bool friends = false;
        while (rows.Count > 0)
        {
            friends |= rows.Any(found => found.Row.IsFriend);
            var last = rows[^1];
            bool over = friends && !last.Row.Kind.StartsWith("Contact", StringComparison.Ordinal); // chats follow
            if (over || last.Box.Bottom + last.Box.Height <= last.View.Bottom) break;
            if (++pages > 40) throw new InvalidOperationException("검색 결과가 너무 많아 끝까지 보지 못했습니다.");
            var next = await ScrollAsync(rows, -240);
            if (SameRows(next, rows)) next = await ScrollAsync(rows, -240); // the end, or the wheel was missed
            if (SameRows(next, rows)) break;
            moved += QtRows.Shift(rows.Select(found => found.Row).ToList(), next.Select(found => found.Row).ToList(), 0)
                ?? throw new InvalidOperationException("검색 결과를 이어서 보지 못했습니다.");
            foreach (var row in next.Select(found => found.Row with { Top = found.Row.Top - moved }))
                if (!all.Any(seen => seen.Kind == row.Kind && seen.Text == row.Text && Math.Abs(seen.Top - row.Top) <= row.Height / 3)) all.Add(row);
            rows = next;
        }
        // Two rows are two people, even if it were one friend listed twice: nothing is sent when it is not clear to whom.
        int people = all.Count(row => IsMatch(row, name));
        if (people != 1) return (people, rows);
        for (; pages > -5 && Matches(rows, name).Count == 0; pages--) rows = await ScrollAsync(rows, 240);
        return (people, rows);
    }

    async Task<List<Found>> ScrollAsync(List<Found> rows, int delta)
    {
        if (rows.Count == 0) return rows;
        kakao.Wheel(Middle(rows[^1].View), delta);
        await Task.Delay(400);
        return await SettledAsync();
    }

    /// <summary>The rows once two looks agree, laid out anew first so that KakaoTalk reports all of them.</summary>
    async Task<List<Found>> SettledAsync()
    {
        int gap = (int)(20 * Native.GetDpiForWindow(kakao.Main) / 96.0);
        kakao.Nudge();
        var last = Look();
        for (int i = 0; i < 10; i++)
        {
            await Task.Delay(80);
            var next = Look();
            bool same = SameRows(next, last);
            last = next;
            if (!same) continue;
            // A hole between two rows: one may still be on its way.
            if (i >= 6 || QtRows.Whole(next.Select(found => found.Row).ToList(), gap)) break;
            kakao.Nudge();
        }
        return last;
    }

    // ---- opening the chat --------------------------------------------------

    const int SecondClickMs = 3000, PressMs = 6000;

    /// <summary>KakaoTalk's visible windows, front to back.</summary>
    List<IntPtr> Stack() => Native.TopLevelWindows(processId).Where(Native.IsWindowVisible).ToList();

    static bool IsChat(IntPtr window) => QtKakao.QmlClass(window).Contains("ChatWindow", StringComparison.Ordinal);

    static string Title(IntPtr window)
    {
        try { return AutomationElement.FromHandle(window).Current.Name ?? ""; }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { return ""; } // closed meanwhile
    }

    static AutomationElement? MessageBox(IntPtr chat)
    {
        try
        {
            var boxes = QtKakao.Find(AutomationElement.FromHandle(chat), Condition.TrueCondition)
                .Where(item => item.Class.StartsWith("TextObjectTextArea", StringComparison.Ordinal)).ToList();
            return boxes.Count == 1 ? boxes[0].Element : null;
        }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { return null; }
    }

    /// <summary>
    /// Opens the chat of the one row <see cref="SearchAsync"/> found: double click, again after 3 s, then pressed the
    /// way a screen reader does. Which window is taken, and when: <see cref="ChatPick"/>, as with the old KakaoTalk.
    /// </summary>
    async Task<(IntPtr Chat, bool OpenedByUs)> OpenChatAsync(string name)
    {
        var stackBefore = Stack();
        bool WasInFront(IntPtr h) => stackBefore.IndexOf(h) == 0 || Native.ActiveWindowOf(kakao.Main) == h;
        // See KakaoSender.OpenChatAsync: a window that was behind must have passed one that is still there.
        bool InFront(IntPtr h, bool was)
        {
            var now = Stack();
            bool active = Native.ActiveWindowOf(kakao.Main) == h;
            if (was) return active || now.IndexOf(h) == 0;
            int at = now.IndexOf(h);
            if (at < 0) return false;
            return stackBefore.TakeWhile(w => w != h).Any(w => !Native.IsIconic(w) && now.IndexOf(w) is var i && i >= 0 && (active || i > at));
        }
        var before = stackBefore.Where(IsChat).ToDictionary(h => h, WasInFront);
        List<ChatPick.Seen> Windows() => Stack().Where(IsChat).Select(h =>
        {
            var title = Title(h);
            bool isNew = !stackBefore.Contains(h);
            // Looking for the box walks through the whole chat, so not in every chat that is open.
            bool hasInput = !isNew && !KakaoNames.Same(title, name) || MessageBox(h) is not null;
            return new ChatPick.Seen(h, title, hasInput, isNew, before.ContainsKey(h) && InFront(h, before[h]), before.GetValueOrDefault(h));
        }).ToList();

        var tried = new List<string>();
        async Task TryOpenAsync(bool press)
        {
            // Rows move while the list is laid out: only one that stayed where it was is clicked.
            for (int i = 0; i < 20; i++)
            {
                var first = Matches(Look(), name);
                await Task.Delay(100);
                var matches = Matches(Look(), name);
                if (matches.Count == 0 || !SameRows(first, matches)) continue;
                if (matches.Any(found => found.Row.Text != matches[0].Row.Text)) break; // no longer what was searched for
                if (press && PressRow(matches[0])) tried.Add("누르기");
                else
                {
                    kakao.DoubleClick(Middle(matches[0].Box));
                    tried.Add("더블클릭");
                }
                return;
            }
            tried.Add("검색 결과를 다시 찾지 못함");
        }

        var clock = Stopwatch.StartNew();
        await TryOpenAsync(press: false);
        while (true)
        {
            await Task.Delay(150);
            int elapsed = (int)clock.ElapsedMilliseconds;
            var windows = Windows();
            if (ChatPick.Choose(windows, name, elapsed) is { } found)
            {
                log($"  채팅창 {(found.IsNew ? "새로 열림" : "이미 열려 있던 것")} ({elapsed / 1000.0:F1}초, {string.Join(", ", tried)})");
                return (found.Window, found.IsNew);
            }
            if (elapsed >= ChatPick.GiveUpMs)
            {
                // Never titles, only their length.
                var fresh = Stack().Where(h => !stackBefore.Contains(h)).Select(h => $"{QtKakao.QmlClass(h)} 제목 {Title(h).Length}자");
                log($"  채팅창을 열지 못함 ({elapsed / 1000.0:F0}초, {string.Join(", ", tried)}): 열려 있던 채팅창 {before.Count}개"
                    + $" (같은 제목 {windows.Count(w => !w.IsNew && KakaoNames.Same(w.Title, name))}개), 새 창 [{string.Join("; ", fresh)}]");
                return (IntPtr.Zero, false);
            }
            if (tried.Count == 1 && elapsed >= SecondClickMs) await TryOpenAsync(press: false);
            else if (tried.Count == 2 && elapsed >= PressMs) await TryOpenAsync(press: true);
        }
    }

    bool PressRow(Found row)
    {
        var element = QtKakao.Find(kakao.Root(), new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem))
            .FirstOrDefault(item => item.Shown && item.Box == row.Box && item.Name == row.Row.Text).Element;
        return element is not null && Press(element);
    }

    /// <summary>The way a screen reader presses something. Can bring KakaoTalk to the front.</summary>
    static bool Press(AutomationElement element)
    {
        try
        {
            if (!element.TryGetCurrentPattern(InvokePattern.Pattern, out var pattern)) return false;
            ((InvokePattern)pattern).Invoke();
            return true;
        }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { return false; }
    }

    // ---- the text ----------------------------------------------------------

    static string ValueOf(AutomationElement box) => ((ValuePattern)box.GetCurrentPattern(ValuePattern.Pattern)).Current.Value ?? "";

    static void SetValue(AutomationElement box, string text) => ((ValuePattern)box.GetCurrentPattern(ValuePattern.Pattern)).SetValue(text);

    /// <summary>What a chat's message box holds now; null when it cannot be read at the moment.</summary>
    static string? Held(IntPtr chat)
    {
        try { return MessageBox(chat) is { } box ? ValueOf(box) : null; }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { return null; }
    }

    /// <summary>'@' opens the list of people to mention; emoji and control characters do not arrive.</summary>
    static bool CanType(string text) => text.All(c => c == '\n' || c != '@' && !char.IsSurrogate(c) && !char.IsControl(c));

    /// <summary>
    /// Puts text into an empty box. Typed as character messages it stays behind the program in use; setting the value
    /// brings KakaoTalk to the front, but takes every character. The caller reads back what the box then holds.
    /// </summary>
    /// <returns>Whether our text was in the box: if it is gone later, it may have been sent (an Enter typed there).</returns>
    static async Task<bool> EnterAsync(IntPtr window, AutomationElement box, string text, bool type)
    {
        if (type && CanType(text))
        {
            QtKakao.Click(window, QtKakao.BoxOf(box)); // the cursor goes into the box
            await Task.Delay(150);
            int sent = 0;
            foreach (char c in text)
            {
                // Enter would send the message: a paragraph separator makes the line break.
                Native.PostMessage(window, Native.WM_CHAR, (IntPtr)(c == '\n' ? '\u2029' : c), (IntPtr)1);
                if (++sent % 200 == 0) await Task.Delay(15);
            }
            // Until it is all there, or nothing arrives any more (then it is set below; late letters would join it).
            string held = "";
            for (int still = 0; still < 8;)
            {
                await Task.Delay(100);
                var now = ValueOf(box);
                if (InputText.Compare(now, text) == InputText.Held.Ours) return true;
                if (now.Length == 0 && held.Length > 0) return true; // gone again: not put in a second time
                still = now == held ? still + 1 : 0;
                held = now;
            }
        }
        // Somebody else's text came in meanwhile (a late draft): not written over. The caller sees it.
        if (!InputText.OnlyOurs(ValueOf(box), text)) return false;
        SetValue(box, text);
        bool wasIn;
        try { wasIn = InputText.Compare(ValueOf(box), text) == InputText.Held.Ours; }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { wasIn = true; } // cannot tell
        await Task.Delay(150);
        return wasIn;
    }

    /// <summary>The same, looked at again for a while: a chat that just lost the front shows nothing for a moment.</summary>
    static async Task<string?> HeldSoonAsync(IntPtr chat)
    {
        for (int i = 0; ; i++)
        {
            if (Held(chat) is { } held) return held;
            if (i >= 15) return null;
            await Task.Delay(150);
        }
    }

    static QtKakao.Item? SendButton(IntPtr chat)
    {
        try
        {
            var buttons = QtKakao.Find(AutomationElement.FromHandle(chat), new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button))
                .Where(item => item.Shown && item.Box is { Width: > 0, Height: > 0 } && SendName.IsMatch(item.Name.Replace("&", "").Trim()) && item.Element.Current.IsEnabled).ToList();
            return buttons.Count == 1 ? buttons[0] : null;
        }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { return null; }
    }

    /// <summary>Takes our own text out again. True when the box turned out to be empty already.</summary>
    bool Clear(IntPtr chat)
    {
        try
        {
            if (MessageBox(chat) is not { } box) { log("  입력창을 비우지 못함 (찾지 못함)"); return false; }
            if (ValueOf(box).Length == 0) return true;
            SetValue(box, "");
            if (ValueOf(box).Length > 0) log("  입력창을 비우지 못함");
        }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { log("  입력창을 비우지 못함: " + ex.GetType().Name); }
        return false;
    }

    async Task<string?> SendInAsync(IntPtr chat, bool openedByUs, string name, string text, bool dryRun)
    {
        bool keepOpen = false, entered = false, pressed = false;
        try
        {
            var title = Title(chat);
            if (!KakaoNames.Same(title, name))
            {
                log($"  채팅방 제목이 이름과 다름 (제목 {title.Length}자, 이름 {name.Length}자)");
                return "room_mismatch";
            }
            await GiveBackAsync();
            AutomationElement? box = null;
            for (int i = 0; i < 25 && (box = MessageBox(chat)) is null; i++) await Task.Delay(150);
            if (box is null) { log("  입력창을 찾지 못함"); return "send_failed"; }
            // A draft KakaoTalk kept for this chat may be put in just after the box is made.
            if (openedByUs) await Task.Delay(500);
            if (await HeldSoonAsync(chat) is not { } draft) { log("  입력창을 읽지 못함"); return "send_failed"; }
            box = MessageBox(chat) ?? box;
            if (draft.Length > 0)
            {
                keepOpen = true;
                log("  입력창에 쓰던 글이 있어 건드리지 않음");
                return "input_not_empty";
            }

            entered = true;
            bool wasIn = await EnterAsync(chat, box, text, type: Native.GetForegroundWindow() != chat);
            await GiveBackAsync();
            QtKakao.Item? button = null;
            for (int i = 0; i < 25 && (button = SendButton(chat)) is null; i++) await Task.Delay(150);
            // Last look before it goes out: exactly our text, nothing somebody typed or a late draft.
            var now = await HeldSoonAsync(chat);
            var held = now is null ? InputText.Held.Different : InputText.Compare(now, text);
            log($"  입력창 확인: {held} (문구 {text.Length}자, 입력창 {now?.Length ?? -1}자), 전송 버튼 {(button is null ? "찾지 못함" : "있음")}");
            if (wasIn && now is not null && held is not (InputText.Held.Ours or InputText.Held.OursAndMore))
            {
                // It was there and is gone: an Enter typed into this chat has sent it, or somebody deleted it.
                keepOpen = now.Length > 0;
                entered = false;
                log("  넣은 글이 전송 버튼을 누르기 전에 사라짐 (보냈는지 알 수 없음)");
                return "unknown_result";
            }
            if (held != InputText.Held.Ours && now is not null && !InputText.OnlyOurs(now, text))
            {
                keepOpen = true;
                entered = false;
                log("  다른 글이 함께 들어 있어 보내지 못함 (입력창을 그대로 두고 채팅창을 열어 둠)");
                return "input_not_empty";
            }
            if (held != InputText.Held.Ours || button is not { } send)
            {
                // Already empty although it was in: it may have been sent meanwhile.
                return Clear(chat) && wasIn ? "unknown_result" : "send_failed";
            }
            if (dryRun)
            {
                log("  [dry-run] 입력창에 넣기까지만 하고 보내지 않음");
                await Task.Delay(1500); // time to look at it
                Clear(chat);
                return null;
            }

            pressed = true;
            QtKakao.Click(chat, send.Box);
            for (int i = 0; i < 35; i++)
            {
                await Task.Delay(200);
                now = Held(chat);
                // Empty, or only what somebody typed right after: ours went out.
                if (now is not null && (now.Length == 0 || InputText.Compare(now, text) == InputText.Held.Other))
                {
                    keepOpen = now.Length > 0;
                    await Task.Delay(400); // before the chat is closed
                    return null;
                }
                if (now is null && !Native.IsWindow(chat)) break;
                // The click did not arrive. The box still holds all of it, so nothing went out yet.
                if (i == 14 && now is not null && InputText.Compare(now, text) == InputText.Held.Ours && SendButton(chat) is { } again)
                {
                    log("  전송 버튼이 눌리지 않아 다른 방법으로 누름");
                    Press(again.Element);
                }
            }
            if (now is null) { log("  보낸 뒤 입력창을 볼 수 없음 (보냈는지 알 수 없음)"); return "unknown_result"; }
            held = InputText.Compare(now, text);
            log($"  전송 버튼을 눌렀지만 입력창이 비지 않음 ({held})");
            if (held == InputText.Held.Ours) return Clear(chat) ? null : "send_failed";
            keepOpen = true; // not only our text: left alone
            return held == InputText.Held.OursAndMore ? "send_failed" : "unknown_result";
        }
        catch (Exception ex) when (pressed)
        {
            log($"  전송 버튼을 누른 뒤 오류 (보냈는지 알 수 없음): {ex.GetType().Name}");
            return "unknown_result";
        }
        catch when (entered)
        {
            Clear(chat);
            throw;
        }
        finally
        {
            if (openedByUs && !keepOpen) await CloseAsync(chat);
        }
    }

    /// <summary>Closes a chat opened here, unless somebody is writing in it.</summary>
    async Task CloseAsync(IntPtr chat)
    {
        if (Held(chat) is { Length: > 0 }) { log("  입력창에 글이 있어 채팅창을 열어 둠"); return; }
        Native.PostMessage(chat, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        for (int i = 0; i < 20; i++)
        {
            await Task.Delay(150);
            if (!Native.IsWindow(chat) || !Native.IsWindowVisible(chat)) return;
        }
        log("  채팅창이 닫히지 않아 열어 둠");
    }
}
