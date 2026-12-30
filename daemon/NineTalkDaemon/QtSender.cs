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
/// 4. "전송" is pressed; the box emptying confirms it. The chat is closed if it was opened here, after photos or files
///    only once their upload had its time (<see cref="UploadingChats"/>).
///
/// Photos and files go through the chat's "파일 전송" button, Windows' file window and KakaoTalk's question
/// (<see cref="AttachAsync"/>).
/// How KakaoTalk takes text, clicks and double clicks as window messages was learned from
/// github.com/mororii/KakaoTalkUI-MCP (MIT); no code was copied.
/// </summary>
sealed class QtSender(QtKakao start, SendSession job)
{
    readonly Action<string> log = job.Log;
    static readonly CancellationToken Never = CancellationToken.None;
    static readonly Regex SendName = new(@"^(전송|보내기|Send)(\([A-Za-z]\))?$", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    static readonly Condition RowKinds = new OrCondition(
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem),
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button)); // the headings

    readonly uint processId = start.ProcessId;
    QtKakao kakao = start;
    /// <summary>Typed letters arrive as they are; false once a typed name came out wrong.</summary>
    bool typing = true;

    public async Task BeginAsync(CancellationToken ct)
    {
        kakao = await kakao.OpenAsync(log, ct);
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

    /// <summary>KakaoTalk's window open at a size at which it can be read and clicked.</summary>
    async Task ShowAsync()
    {
        kakao = await kakao.OpenAsync(log, Never);
        job.User.Remember(processId, kakao.Main);
        // Minimized: nothing to click. Maximized: rows that come in by scrolling are not reported (QtKakao.Nudge).
        // Twice, because a minimized window may come back maximized.
        for (int i = 0; i < 2 && (Native.IsIconic(kakao.Main) || Native.IsZoomed(kakao.Main)); i++)
        {
            Native.ShowWindow(kakao.Main, Native.SW_SHOWNOACTIVATE);
            await Task.Delay(500);
        }
        if (Native.IsZoomed(kakao.Main)) throw new InvalidOperationException("카카오톡 창이 최대화되어 있습니다. 원래 크기로 줄인 뒤 다시 시도해 주세요.");
    }

    /// <summary>
    /// Returns null when everything went out (dry-run: would have), otherwise an error code, as
    /// <see cref="KakaoSender.SendOneAsync"/> does (with <see cref="KakaoSender.StopSuffix"/> when it would fail for everyone).
    /// </summary>
    public async Task<string?> SendOneAsync(string name, bool byName, IReadOnlyList<string> texts, IReadOnlyList<string> photos, IReadOnlyList<string> files, bool attachFirst, bool dryRun)
    {
        texts = texts.Select(text => text.Replace("\r\n", "\n").Replace('\r', '\n')).ToList();
        await ShowAsync();
        try
        {
            var (problem, friend) = await SearchAsync(name, byName);
            if (problem is not null) return problem;
            if (job.Stopping) return KakaoSender.Stopped;
            // From here on by the friend's name in KakaoTalk, which is also the chat's title.
            var (chat, openedByUs) = await OpenChatAsync(friend);
            return chat == IntPtr.Zero ? "send_failed" : await SendInAsync(chat, openedByUs, friend, texts, photos, files, attachFirst, dryRun);
        }
        finally
        {
            await CloseSearchAsync();
        }
    }

    async Task CloseSearchAsync()
    {
        // Never in the way of the result: the next recipient closes it again.
        try { await QtFriendReader.CloseSearchAsync(kakao, Never); }
        catch (Exception ex) { log("  검색창을 닫지 못함: " + ex.Message); }
        await GiveBackAsync();
    }

    // ---- looking friends up without sending ----------------------------------

    /// <summary>
    /// How long to wait before a search found nobody. With thousands of friends the results can take seconds: twice as
    /// long as the slowest answer so far. Longest while the friends of the search before are still there.
    /// </summary>
    const int NobodyFirstMs = 3000, NobodyMinMs = 1500, NobodyMaxMs = 5000;
    int NobodyMs => answered ? Math.Clamp(slowest * 2, NobodyMinMs, NobodyMaxMs) : NobodyFirstMs;
    int slowest;
    /// <summary>Friends given back so far: their rows are still there when the next text is put in, which is not late.</summary>
    readonly HashSet<string> given = new();
    /// <summary>The search answered before: an empty result means nobody.</summary>
    bool answered;

    /// <summary>Runs <paramref name="work"/>, which calls <see cref="FindAsync"/>, with the window open, and puts everything back after it.</summary>
    public async Task WhileSearchingAsync(Func<Task> work)
    {
        bool wasIconic = Native.IsIconic(kakao.Main);
        string[]? back = null;
        await ShowAsync();
        try
        {
            back = QtFriendReader.SelectedTab(kakao);
            await OpenSearchAsync();
            await work();
        }
        finally
        {
            await CloseSearchAsync();
            try
            {
                if (back is not null) QtFriendReader.OpenTab(kakao, back);
                if (wasIconic) Native.ShowWindow(kakao.Main, Native.SW_SHOWMINNOACTIVE);
            }
            catch { /* restoring is best effort */ }
        }
    }

    /// <summary>
    /// The friends the search shows for a text. Nothing is clicked in the results. wanted: all texts that are looked for,
    /// one after the other: the result of the one before may come up only now, and its friends are given back too.
    /// </summary>
    public async Task<List<FriendName?>> FindAsync(string text, IReadOnlyCollection<string> wanted)
    {
        var late = new Dictionary<string, int>(); // name -> how many friends of that name one look showed
        for (int round = 0; ; round++)
        {
            job.Stop.ThrowIfCancellationRequested();
            var field = QtFriendReader.SearchField(kakao)?.Element ?? await OpenSearchAsync();
            var before = Look();
            if (ValueOf(field).Length > 0) SetValue(field, "");
            await EnterAsync(kakao.Main, field, text, typing && Native.GetForegroundWindow() != kakao.Main);
            if (ValueOf(field) != text)
            {
                typing = false;
                SetValue(field, "");
                await Task.Delay(150);
                SetValue(field, text);
                await Task.Delay(200);
            }
            if (ValueOf(field) != text) throw new InvalidOperationException("카카오톡 검색창에 이름이 들어가지 않았습니다.");
            await GiveBackAsync();

            var rows = new List<Found>();
            var names = new List<string>();
            int same = 0, seen = -1, nudge = 1000;
            var clock = Stopwatch.StartNew();
            while (clock.ElapsedMilliseconds < 7000)
            {
                await Task.Delay(150, job.Stop);
                var next = Look();
                same = SameRows(next, rows) ? same + 1 : 0;
                rows = next;
                names = rows.Where(found => found.Row.IsFriend).Select(found => QtFriendWalk.NameOf(found.Row.Text)).ToList();
                // Counted while nothing moves only: a row can be reported twice while the results change.
                if (same >= 1)
                    foreach (var group in names.Where(name => !given.Contains(name) && wanted.Any(other => KakaoNames.Holds(name, other))).GroupBy(name => name))
                        late[group.Key] = Math.Max(late.GetValueOrDefault(group.Key), group.Count());
                bool fresh = !SameRows(rows, before);
                // Only what holds the text: rows still there from the last search do not.
                bool hit = names.Any(name => KakaoNames.Holds(name, text));
                if (hit && fresh && seen < 0) seen = (int)clock.ElapsedMilliseconds;
                int enough = hit && fresh ? 600 : !hit && !fresh && names.Count > 0 ? NobodyMaxMs : round > 0 ? NobodyMinMs : NobodyMs;
                if (same >= 3 && clock.ElapsedMilliseconds >= enough) break;
                // KakaoTalk does not always report the rows it shows until they are laid out anew.
                if (!hit && clock.ElapsedMilliseconds >= nudge)
                {
                    kakao.Nudge();
                    nudge += 1000;
                }
            }
            var hits = names.Where(name => KakaoNames.Holds(name, text)).ToList();
            // No names in the log: only what kinds of rows there were, and how long it took.
            log($"  찾기: 맞는 친구 {hits.Count}명, 늦게 나온 친구 {late.Keys.Except(hits).Count()}명, {clock.ElapsedMilliseconds}ms ({string.Join(", ", rows.GroupBy(found => found.Row.Kind).Select(g => $"{g.Key} {g.Count()}"))})");
            if (seen >= 0) slowest = Math.Max(slowest, seen);
            if (late.Keys.Except(hits).Any()) slowest = Math.Max(slowest, NobodyMaxMs / 2); // slower than was waited for
            if (hits.Count > 0) answered = true;
            foreach (var (name, times) in late) hits.AddRange(Enumerable.Repeat(name, Math.Max(0, times - hits.Count(one => one == name))));
            given.UnionWith(hits);
            if (hits.Count > 0 || answered || round > 0) return hits.Select(name => (FriendName?)new FriendName(name, false)).ToList();
            typing = !typing; // perhaps KakaoTalk did not notice the text: once more, put in the other way
        }
    }

    Task GiveBackAsync() => job.User.GiveBackAsync();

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

    static bool IsMatch(QtRow row, string name, bool byName = false) => row.IsFriend && KakaoNames.Fits(QtFriendWalk.NameOf(row.Text), name, byName);

    static List<Found> Matches(List<Found> rows, string name, bool byName = false) => rows.Where(found => IsMatch(found.Row, name, byName)).ToList();

    static bool SameRows(List<Found> a, List<Found> b) => a.Select(found => found.Row).SequenceEqual(b.Select(found => found.Row));

    /// <summary>Searches for the name and leaves its row on screen. Returns the error code when it is not exactly one friend, else that friend's name.</summary>
    async Task<(string? Problem, string Friend)> SearchAsync(string name, bool byName)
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
            await EnterAsync(kakao.Main, field, name, type && typing);
            if (ValueOf(field) != name)
            {
                // Only a search: whatever came out is replaced.
                if (type && typing) log($"  친 이름이 검색창에 다르게 들어감 ({name.Length}자 → {ValueOf(field).Length}자), 앞으로는 다른 방법으로 넣음");
                if (type) typing = false;
                SetValue(field, "");
                await Task.Delay(150);
                SetValue(field, name);
                await Task.Delay(200);
            }
            if (ValueOf(field) != name) throw new InvalidOperationException("카카오톡 검색창에 이름이 들어가지 않았습니다.");
            var (people, rows) = await ResultsAsync(name, byName, before);
            log($"  검색 결과: 이 이름의 친구 {people}명 ({string.Join(", ", rows.GroupBy(found => found.Row.Kind).Select(g => $"{g.Key} {g.Count()}"))})");
            if (people > 1) return ("duplicate_name", name);
            if (people == 1)
            {
                if (!byName) return (null, name);
                return Matches(rows, name, byName) is [var row, ..] ? (null, QtFriendWalk.NameOf(row.Row.Text)) : ("send_failed", name);
            }
            if (rows.Count > 0 && !SameRows(rows, before)) break; // the search works, the friend is not there
        }
        return ("not_found", name);
    }

    /// <summary>Waits for the results, looks through all friends among them and leaves the name's row on screen.</summary>
    async Task<(int People, List<Found> Rows)> ResultsAsync(string name, bool byName, List<Found> before)
    {
        var clock = Stopwatch.StartNew();
        var rows = new List<Found>();
        int same = 0;
        while (clock.ElapsedMilliseconds < 7000)
        {
            await Task.Delay(150, job.Stop);
            var next = Look();
            same = SameRows(next, rows) ? same + 1 : 0;
            rows = next;
            // Results arrive in parts: taken once nothing changed for a moment. The same rows as before the name
            // was typed may still be the old ones, and an empty list may still fill up, so both get longer.
            bool sure = Matches(rows, name, byName).Count > 0 && !SameRows(rows, before);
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
        int people = all.Count(row => IsMatch(row, name, byName));
        if (people != 1) return (people, rows);
        for (; pages > -5 && Matches(rows, name, byName).Count == 0; pages--) rows = await ScrollAsync(rows, 240);
        return (people, rows);
    }

    async Task<List<Found>> ScrollAsync(List<Found> rows, int delta)
    {
        if (rows.Count == 0) return rows;
        kakao.Wheel(Middle(rows[^1].View), delta);
        await Task.Delay(400, job.Stop);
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

    async Task<string?> SendInAsync(IntPtr chat, bool openedByUs, string name, IReadOnlyList<string> texts, IReadOnlyList<string> photos, IReadOnlyList<string> files, bool attachFirst, bool dryRun)
    {
        bool keepOpen = false, ours = openedByUs;
        int sentSteps = 0, pause = 0; // pause: before the next step
        var uploading = DateTime.MinValue; // until when an upload may still run in this chat
        try
        {
            var title = Title(chat);
            if (!KakaoNames.Same(title, name))
            {
                log($"  채팅방 제목이 이름과 다름 (제목 {title.Length}자, 이름 {name.Length}자, {KakaoNames.Difference(title, name)})");
                return "room_mismatch";
            }
            // The same person again in one job: the chat is still open for the last upload.
            if (job.Uploads.Take(chat) is DateTime until) { ours = true; uploading = until; }
            await job.User.GiveBackAsync(chat);
            AutomationElement? box = null;
            for (int i = 0; i < 25 && (box = MessageBox(chat)) is null; i++) await Task.Delay(150);
            if (box is null) { log("  입력창을 찾지 못함"); return "send_failed"; }
            // A draft KakaoTalk kept for this chat may be put in just after the box is made.
            if (openedByUs) await Task.Delay(500);
            if (await HeldSoonAsync(chat) is not { } draft) { log("  입력창을 읽지 못함"); return "send_failed"; }
            if (draft.Length > 0)
            {
                keepOpen = true;
                log("  입력창에 쓰던 글이 있어 건드리지 않음");
                return "input_not_empty";
            }

            async Task<string?> TextStep(string text)
            {
                var (error, keep) = await SendTextAsync(chat, text, dryRun);
                keepOpen |= keep;
                pause = KakaoSender.TextPauseMs;
                if (error is null && !dryRun) sentSteps++;
                return error is null or "unknown_result" || sentSteps == 0 ? error : "partial_sent";
            }
            // Several photos at once arrive as one bundle.
            async Task<string?> PhotosStep(string[] group, int first)
            {
                if (group.Length > 1 && !job.PhotosOneByOne)
                {
                    var error = await AttachStep(group, $"사진 {first + 1}~{first + group.Length} 묶음", 60_000 * group.Length, orOneByOne: true);
                    if (!job.PhotosOneByOne) return error;
                }
                for (int n = 0; n < group.Length; n++)
                {
                    if (!await job.PauseAsync(n > 0 ? pause : 0)) return sentSteps > 0 ? "partial_sent" : KakaoSender.Stopped;
                    if (await AttachStep(new[] { group[n] }, $"사진 {first + n + 1}", 60_000) is string error) return error;
                }
                return null;
            }
            async Task<string?> AttachStep(IReadOnlyList<string> paths, string what, int maxUploadMs, bool orOneByOne = false)
            {
                var (problem, unsure) = await AttachAsync(chat, paths, what, dryRun);
                await GiveBackAsync();
                if (problem is null)
                {
                    if (dryRun) return null;
                    sentSteps++;
                    long size = paths.Sum(path => new FileInfo(path) is { Exists: true } file ? file.Length : 0);
                    uploading = job.Uploads.Uploading(size, maxUploadMs, uploading);
                    pause = SendSession.NextStepMs(size);
                    log($"  {what} 보냄 (올라가는 동안 채팅창을 {(uploading - DateTime.Now).TotalSeconds:F0}초 열어 둠)");
                    return null;
                }
                log($"  {what}: {problem}{(unsure ? " (보냈는지 알 수 없음)" : "")}");
                if (unsure)
                {
                    keepOpen = true; // closing the chat would drop what may be on its way
                    return "unknown_result";
                }
                if (orOneByOne)
                {
                    log("  아무것도 나가지 않아 한 장씩 보냄");
                    job.PhotosOneByOne = true;
                    return null;
                }
                // The windows are the same for everyone: the job stops instead of sending everyone half of it.
                return (sentSteps > 0 ? "partial_sent" : "send_failed") + KakaoSender.StopSuffix;
            }
            var steps = photos.Chunk(SendSession.BundleMax).Select((group, n) => (Func<Task<string?>>)(() => PhotosStep(group, n * SendSession.BundleMax)))
                .Concat(files.Select((path, n) => (Func<Task<string?>>)(() => AttachStep(new[] { path }, $"파일 {n + 1}", 120_000)))).ToList();
            steps.InsertRange(attachFirst ? steps.Count : 0, texts.Select(text => (Func<Task<string?>>)(() => TextStep(text))));
            try
            {
                foreach (var step in steps)
                {
                    if (!await job.PauseAsync(pause)) return sentSteps > 0 ? "partial_sent" : KakaoSender.Stopped;
                    pause = 0;
                    if (await step() is string error) return error;
                }
            }
            catch (Exception ex) when (sentSteps > 0)
            {
                // Part of it already went out: never recorded as a plain failure (it would be sent again).
                log("  일부 보낸 뒤 오류: " + ex.Message);
                return "partial_sent";
            }
            return null;
        }
        finally
        {
            if (ours && !keepOpen)
            {
                if (uploading > DateTime.Now) job.Uploads.Add(chat, uploading, () => CloseUploadedAsync(chat));
                else await CloseAsync(chat);
            }
        }
    }

    /// <summary>Puts the text into the empty box and sends it. KeepOpen: the box holds something that is not ours.</summary>
    async Task<(string? Error, bool KeepOpen)> SendTextAsync(IntPtr chat, string text, bool dryRun)
    {
        bool keepOpen = false, entered = false, pressed = false;
        async Task<string?> Send()
        {
            // Waited for: right after a photo the chat went behind again and shows nothing for a moment.
            var before = await HeldSoonAsync(chat);
            AutomationElement? found = null;
            for (int i = 0; i < 15 && before is not null && (found = MessageBox(chat)) is null; i++) await Task.Delay(150);
            if (before is null || found is not { } box) { log("  입력창을 읽지 못함"); return "send_failed"; }
            if (before.Length > 0)
            {
                // Typed there while a photo was sent.
                keepOpen = true;
                log("  입력창에 쓰던 글이 있어 건드리지 않음");
                return "input_not_empty";
            }

            entered = true;
            bool wasIn = await EnterAsync(chat, box, text, type: typing && Native.GetForegroundWindow() != chat);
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

            if (job.Stopping)
            {
                log("  중단을 눌러 보내기 전에 문구를 지움");
                if (Clear(chat) && wasIn) return "unknown_result";
                if (await HeldSoonAsync(chat) is { Length: 0 }) return KakaoSender.Stopped;
                // Our text is still in there and somebody may send it by hand: not left waiting to be sent again.
                keepOpen = true;
                return "send_failed";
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
        try { return (await Send(), keepOpen); }
        catch (Exception ex) when (pressed)
        {
            log($"  전송 버튼을 누른 뒤 오류 (보냈는지 알 수 없음): {ex.GetType().Name}");
            return ("unknown_result", keepOpen);
        }
        catch when (entered)
        {
            Clear(chat);
            throw;
        }
    }

    // ---- photos and files --------------------------------------------------

    static readonly Regex SheetSendName = new(@"^(\d+\s*개\s*)?(전송|보내기)(\([A-Za-z]\))?$|^Send( \d+)?$", RegexOptions.Compiled | RegexOptions.IgnoreCase);

    /// <summary>What KakaoTalk asks with before a chosen file goes out. Host: the window its buttons are clicked in.</summary>
    readonly record struct Sheet(AutomationElement Element, IntPtr Host);

    /// <summary>
    /// The question is part of the chat, or a window of its own that came up since <paramref name="before"/>.
    /// Throws what <see cref="QtKakao.IsPassing"/> knows when KakaoTalk is too busy to tell.
    /// </summary>
    Sheet? FindSheet(IntPtr chat, HashSet<IntPtr> before)
    {
        var fresh = Stack().Where(h => h != chat && !before.Contains(h) && Native.ClassName(h) != "#32770" && MayBeOf(chat, h)).ToList();
        foreach (var h in fresh)
            if (IsSheet(QtKakao.QmlClass(h))) return new Sheet(AutomationElement.FromHandle(h), h);
        var inside = QtKakao.Find(AutomationElement.FromHandle(chat), Condition.TrueCondition).FirstOrDefault(item => item.Shown && IsSheet(item.Class));
        if (inside.Element is not null) return new Sheet(inside.Element, chat);
        // Under another name: only with a send button in it (a tooltip is a window of the chat, too).
        foreach (var h in fresh.Where(w => Native.GetWindow(w, Native.GW_OWNER) == chat))
        {
            var other = new Sheet(AutomationElement.FromHandle(h), h);
            if (SheetSendButton(other) is not null) return other;
        }
        return null;
    }

    /// <summary>Not a window of another chat, where somebody may be sending a file right now. Qt leaves some windows without an owner.</summary>
    bool MayBeOf(IntPtr chat, IntPtr window)
    {
        var owner = Native.GetWindow(window, Native.GW_OWNER);
        return owner == IntPtr.Zero || owner == chat || owner == kakao.Main || Native.ClassName(owner) == "#32770";
    }

    static bool IsSheet(string qmlClass) =>
        qmlClass.StartsWith("FileTransferWindow", StringComparison.Ordinal) || qmlClass.StartsWith("ClipboardImageWindow", StringComparison.Ordinal);

    static List<QtKakao.Item> Buttons(AutomationElement root) =>
        QtKakao.Find(root, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button))
            .Where(item => item.Shown && item.Box is { Width: > 0, Height: > 0 } && item.Element.Current.IsEnabled).ToList();

    static QtKakao.Item? SheetSendButton(Sheet sheet)
    {
        var buttons = Buttons(sheet.Element);
        var named = buttons.Where(item => SheetSendName.IsMatch(item.Name.Replace("&", "").Trim())).ToList();
        return named.Count == 1 ? named[0] : null;
    }

    /// <summary>Waits for the question to go away: gone on two looks in a row.</summary>
    async Task<bool> SheetGoneAsync(IntPtr chat, HashSet<IntPtr> before, int timeoutMs)
    {
        var clock = Stopwatch.StartNew();
        for (int gone = 0; clock.ElapsedMilliseconds < timeoutMs;)
        {
            await Task.Delay(150);
            try { gone = FindSheet(chat, before) is null ? gone + 1 : 0; }
            catch (Exception ex) when (QtKakao.IsPassing(ex)) { gone = 0; } // cannot tell now
            if (gone >= 2) return true;
        }
        return false;
    }

    /// <summary>Answers the question with no: nothing goes out. False when it stays.</summary>
    async Task<bool> CancelAsync(Sheet sheet, IntPtr chat, HashSet<IntPtr> before)
    {
        try
        {
            var no = Buttons(sheet.Element).Where(item => item.Name is "취소" or "닫기" or "Cancel" or "Close").Select(item => (QtKakao.Item?)item).FirstOrDefault();
            if (no is { } button) QtKakao.Click(sheet.Host, button.Box);
            else if (sheet.Host != chat) Native.PostMessage(sheet.Host, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { } // gone already, perhaps
        return await SheetGoneAsync(chat, before, 3000);
    }

    /// <summary>
    /// Several photos: should KakaoTalk ask with a box whether to bundle them ("묶어 보내기"), it is ticked. No such box is
    /// fine. Not seen yet on a real PC, so the log says what was there.
    /// </summary>
    void TurnOnBundle(Sheet sheet)
    {
        try
        {
            var boxes = QtKakao.Find(sheet.Element, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.CheckBox))
                .Where(item => item.Shown && item.Name.Contains('묶')).ToList();
            if (boxes.Count != 1 || !boxes[0].Element.TryGetCurrentPattern(TogglePattern.Pattern, out var pattern))
            {
                log($"  묶어 보내기 칸 {boxes.Count}개, 확인 창 안: {Kinds(sheet.Element)}");
                return;
            }
            var toggle = (TogglePattern)pattern;
            var was = toggle.Current.ToggleState;
            if (was != ToggleState.On) toggle.Toggle();
            log($"  묶어 보내기 칸: {(was == ToggleState.On ? "이미 켜져 있음" : "켬")}");
        }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { log("  묶어 보내기 칸을 읽지 못함: " + ex.GetType().Name); }
    }

    /// <summary>For the log: what kinds of things there are, without their text.</summary>
    static string Kinds(AutomationElement root)
    {
        try
        {
            return string.Join(", ", QtKakao.Find(root, Condition.TrueCondition)
                .GroupBy(item => $"{item.Type.ProgrammaticName.Replace("ControlType.", "")} {item.Class}").Select(group => $"{group.Key} {group.Count()}"));
        }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { return ex.GetType().Name; }
    }

    /// <summary>For the log: the names of its buttons. Longer ones are left out: they could hold a file's name.</summary>
    static string ButtonNames(AutomationElement root)
    {
        try
        {
            return string.Join(", ", QtKakao.Find(root, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button))
                .Select(item => item.Name.Length <= 10 && !item.Name.Contains('.') ? $"'{item.Name}'" : $"{item.Name.Length}자"));
        }
        catch (Exception ex) when (QtKakao.IsPassing(ex)) { return ex.GetType().Name; }
    }

    /// <summary>
    /// Sends one photo or file, or several photos at once: the chat's "파일 전송" button opens Windows' file window, the path goes in there, and
    /// KakaoTalk's question is answered with "전송". The question closing means it was sent.
    /// Nothing can go out before 열기 is pressed in the file window, so every failure until then is a plain one.
    /// "전송" is pressed once only: a question that closes late cannot be told from one that missed the click.
    /// </summary>
    /// <returns>What went wrong (null: sent), and whether it may have gone out all the same.</returns>
    async Task<(string? Problem, bool Unsure)> AttachAsync(IntPtr chat, IReadOnlyList<string> paths, string what, bool dryRun)
    {
        var path = SendSession.FileNames(paths);
        // Not one the user has open in another chat.
        List<IntPtr> Dialogs() => Stack().Where(h => Native.ClassName(h) == "#32770" && MayBeOf(chat, h)).ToList();
        var before = Stack().ToHashSet();
        if (await KakaoSender.WaitForAsync(20_000, () => Dialogs().Count == 0 ? (bool?)true : null) is null) return ("카카오톡에 다른 창(파일 선택 등)이 열려 있음", false);
        QtKakao.Item? button = null;
        for (int i = 0; i < 20 && button is null; i++)
        {
            if (i > 0) await Task.Delay(150);
            try
            {
                if (FindSheet(chat, before) is not null) return ("채팅창에 보내지 않은 파일 전송 창이 열려 있음", false);
                var found = Buttons(AutomationElement.FromHandle(chat)).Where(item => item.Name is "파일 전송" or "파일전송" or "Send file" or "Send File" or "File Transfer").ToList();
                if (found.Count == 1) button = found[0];
            }
            catch (Exception ex) when (QtKakao.IsPassing(ex)) { } // busy: again
        }
        if (button is not { } attach) return ("채팅창의 파일 전송 단추를 찾지 못함", false);

        // While the file window is open KakaoTalk hardly answers UI Automation: only plain window calls until it is closed.
        QtKakao.Click(chat, attach.Box);
        if (await KakaoSender.WaitForAsync<IntPtr>(8000, () => Dialogs().Select(h => (IntPtr?)h).FirstOrDefault()) is not IntPtr dialog)
        {
            log($"  새 창 [{string.Join("; ", Stack().Where(h => !before.Contains(h)).Select(h => $"{Native.ClassName(h)}, 소유 창 {Native.ClassName(Native.GetWindow(h, Native.GW_OWNER))}"))}]");
            return ("파일 선택 창이 뜨지 않음", false);
        }
        await Task.Delay(300);
        var dialogOwner = Native.GetWindow(dialog, Native.GW_OWNER);
        log($"  파일 선택 창이 뜸 (소유 창: {(dialogOwner == chat ? "채팅창" : dialogOwner == IntPtr.Zero ? "없음" : dialogOwner == kakao.Main ? "메인 창" : "다른 창")})");
        if (Dialogs().Count != 1) return ("파일 선택 창이 이 채팅창의 것인지 알 수 없어 건드리지 않음", false);
        job.User.AddOurs(dialog);
        await GiveBackAsync();
        // Always closed one way or another: an Enter could send what is in it.
        var nameBox = KakaoSender.FileNameBox(dialog);
        if (nameBox == IntPtr.Zero) return ("파일 선택 창의 파일 이름 칸을 찾지 못함", !await KakaoSender.CancelSheetAsync(dialog));
        Native.SetText(nameBox, path);
        await Task.Delay(200);
        if (Native.GetText(nameBox) != path) return ("파일 이름 칸에 경로가 들어가지 않음", !await KakaoSender.CancelSheetAsync(dialog));
        var open = Native.ChildWindows(dialog).FirstOrDefault(h => Native.GetParent(h) == dialog && Native.GetDlgCtrlID(h) == Native.IDOK && Native.ClassName(h) == "Button");
        if (open == IntPtr.Zero) return ("파일 선택 창의 열기 단추를 찾지 못함", !await KakaoSender.CancelSheetAsync(dialog));
        if (dryRun)
        {
            log($"  [dry-run] {what}: 파일 이름 칸에 경로를 넣기까지만 하고 취소");
            await Task.Delay(1000); // time to look at it
            return await KakaoSender.CancelSheetAsync(dialog) ? (null, false) : ("파일 선택 창이 닫히지 않음", true);
        }

        Native.PostMessage(dialog, Native.WM_COMMAND, (IntPtr)Native.IDOK, open);
        try
        {
            // The file window closes, or stays under the question until that is answered (as in the old KakaoTalk).
            bool Asked() => Stack().Any(w => !before.Contains(w) && Native.ClassName(w) != "#32770" && Native.GetWindow(w, Native.GW_OWNER) is var owner
                && (owner == chat || owner == dialog) && Native.WindowRect(w) is { Width: >= 200, Height: >= 120 });
            bool DialogOpen() => Native.IsWindow(dialog) && Native.IsWindowVisible(dialog);
            // Windows' own "no such file" box over the file window: it certainly did not take the paths.
            bool Refused() => Stack().Any(w => Native.ClassName(w) == "#32770" && Native.GetWindow(w, Native.GW_OWNER) == dialog);
            bool several = paths.Count > 1, refused = false;
            if (await KakaoSender.WaitForAsync(6000 + (paths.Count - 1) * 500, () => !DialogOpen() || Asked() || several && (refused = Refused()) ? (bool?)true : null) is null || refused)
            {
                // It did not take the path (or says so in a window of its own): nothing was chosen.
                log($"  파일 선택 창이 닫히지 않음 (열린 창 {Dialogs().Count}개) → 취소");
                foreach (var h in Stack().Where(w => Native.GetWindow(w, Native.GW_OWNER) == dialog)) await KakaoSender.CancelSheetAsync(h);
                // Several photos are sent one by one after a plain failure, so there it must be certain: without that box the
                // file window may have closed because KakaoTalk took them after all, late.
                return ("파일 선택 창이 파일을 받지 않음", !await KakaoSender.CancelSheetAsync(dialog) || several && !refused);
            }

            Sheet? question = null;
            QtKakao.Item? send = null;
            for (var clock = Stopwatch.StartNew(); send is null && clock.ElapsedMilliseconds < 10_000 + (paths.Count - 1) * 500;)
            {
                await Task.Delay(200);
                try
                {
                    question = FindSheet(chat, before);
                    if (question is { } asked) send = SheetSendButton(asked);
                }
                catch (Exception ex) when (QtKakao.IsPassing(ex)) { } // still being made
            }
            if (question is not { } sheet)
            {
                log($"  새 창 [{string.Join("; ", Stack().Where(h => !before.Contains(h)).Select(QtKakao.QmlClass))}], 채팅창 안: {Kinds(AutomationElement.FromHandle(chat))}");
                return ("파일을 고른 뒤 전송 확인 창을 찾지 못함", true); // it may have gone out at once
            }
            if (send is not { } yes)
            {
                log($"  확인 창 안: {Kinds(sheet.Element)}, 단추 [{ButtonNames(sheet.Element)}]");
                return ("전송 확인 창의 전송 단추를 찾지 못함 (카카오톡이 받지 않는 파일일 수 있음)", !await CancelAsync(sheet, chat, before));
            }
            if (sheet.Host != chat) job.User.AddOurs(sheet.Host);
            await GiveBackAsync();
            if (paths.Count > 1) TurnOnBundle(sheet);
            await Task.Delay(200); // in its place by now
            try { if (SheetSendButton(sheet) is { } settled) yes = settled; }
            catch (Exception ex) when (QtKakao.IsPassing(ex)) { } // busy: where it was
            log($"  확인 창의 전송 누름 ({(sheet.Host == chat ? "채팅창 안" : "따로 뜬 창")}, 단추 {yes.Name.Length}자)");
            QtKakao.Click(sheet.Host, yes.Box);
            if (!await SheetGoneAsync(chat, before, 12_000 + (paths.Count - 1) * 500))
            {
                log($"  확인 창 안: {Kinds(sheet.Element)}, 단추 [{ButtonNames(sheet.Element)}]");
                await CancelAsync(sheet, chat, before);
                return ("전송을 눌러도 확인 창이 남음", true);
            }
            // Before the wait below: what the user types meanwhile must not go into this chat.
            await GiveBackAsync();
            if (DialogOpen() && !await KakaoSender.CancelSheetAsync(dialog)) return ("파일 선택 창이 닫히지 않음", true);
        }
        catch (Exception ex) { return ($"파일을 고른 뒤 오류 {ex.GetType().Name}", true); }
        return (null, false);
    }

    /// <summary>Closes a chat whose upload had its time, unless somebody is reading or writing in it by now.</summary>
    /// <returns>False when KakaoTalk would not close it.</returns>
    async Task<bool> CloseUploadedAsync(IntPtr chat)
    {
        if (UserWindow.IsReading(chat) || Native.IsIconic(chat) || await HeldSoonAsync(chat) is not { Length: 0 })
        {
            log("  사용자가 보고 있거나 입력창이 비었는지 알 수 없어 채팅창을 열어 둠");
            return true;
        }
        job.User.Remember(processId, kakao.Main);
        bool closed = await CloseAsync(chat);
        await GiveBackAsync();
        return closed;
    }

    /// <summary>Closes a chat opened here, unless somebody is writing in it.</summary>
    /// <returns>False when KakaoTalk would not close it.</returns>
    async Task<bool> CloseAsync(IntPtr chat)
    {
        if (Held(chat) is { Length: > 0 }) { log("  입력창에 글이 있어 채팅창을 열어 둠"); return true; }
        Native.PostMessage(chat, Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        for (int i = 0; i < 20; i++)
        {
            await Task.Delay(150);
            if (!Native.IsWindow(chat) || !Native.IsWindowVisible(chat)) return true;
        }
        log("  채팅창이 닫히지 않아 열어 둠");
        return false;
    }
}
