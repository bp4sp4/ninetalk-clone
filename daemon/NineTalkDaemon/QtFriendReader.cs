using System.Windows.Automation;

namespace NineTalkDaemon;

/// <summary>
/// Reads the friends of the new KakaoTalk (<see cref="QtKakao"/>). Its list tells UI Automation the text of every
/// row on screen, so names are exact: no capture, no OCR. Only rows near the screen exist, so the list is scrolled
/// from top to bottom and the looks are joined on the rows they share (<see cref="QtRows.Shift"/>).
///
/// Like the old reader it only scrolls and presses the friend tab (and the search button when the search is open).
/// Nothing in the list is clicked and no key is sent, so no chat opens.
/// </summary>
static class QtFriendReader
{
    const int FirstWheel = 240, LeastWheel = 120, MostWheel = 12_000; // 120 is one notch
    const int GlideMs = 260;
    const int MaxPages = 3000, MaxLost = 20;

    static readonly string[] FriendTab = { "친구", "Friends" }, ChatTab = { "채팅", "Chats" }, MoreTab = { "더보기", "More" };

    public static async Task<ReadSummary> ReadAsync(QtKakao kakao, Action<FriendName> onName, CancellationToken ct, Action<string> log)
    {
        kakao = await kakao.OpenAsync(log, ct);
        if (Native.IsZoomed(kakao.Main)) throw new InvalidOperationException("카카오톡 창이 최대화되어 있어 읽지 못합니다. 원래 크기로 줄인 뒤 다시 시도해 주세요.");
        bool wasIconic = Native.IsIconic(kakao.Main);
        string[]? back = null;
        try
        {
            if (wasIconic)
            {
                Native.ShowWindow(kakao.Main, Native.SW_SHOWNOACTIVATE);
                await Task.Delay(500, ct);
            }
            await CloseSearchAsync(kakao, ct);
            if (FindList(kakao) is null)
            {
                back = SelectedTab(kakao);
                await OpenFriendTabAsync(kakao, ct);
            }
            return await new Reader(kakao, onName, ct, log).ReadAsync();
        }
        catch (Exception ex) when (ex is ElementNotAvailableException or System.Runtime.InteropServices.COMException)
        {
            throw Changed();
        }
        finally
        {
            try
            {
                if (back is not null && Tab(kakao, back) is { } tab) kakao.Click(tab.Box);
                if (wasIconic) Native.ShowWindow(kakao.Main, Native.SW_SHOWMINNOACTIVE);
            }
            catch { /* restoring is best effort */ }
        }
    }

    static InvalidOperationException Changed() => new("읽는 도중 카카오톡 화면이 바뀌었습니다 (잠금/탭 이동).");

    // ---- getting to the list -----------------------------------------------

    internal static QtKakao.Item? FindList(QtKakao kakao) =>
        kakao.Shown(ControlType.List).Where(item => item.Class.StartsWith("ContactList", StringComparison.Ordinal)).Select(item => (QtKakao.Item?)item).FirstOrDefault();

    /// <summary>The left bar's button. The chat tab has tabs of its own with the same names, further on.</summary>
    static QtKakao.Item? Tab(QtKakao kakao, string[] names) =>
        kakao.Shown(ControlType.TabItem).Where(item => names.Contains(item.Name)).Select(item => (QtKakao.Item?)item).FirstOrDefault();

    internal static string[]? SelectedTab(QtKakao kakao)
    {
        foreach (var names in new[] { ChatTab, MoreTab })
            if (Tab(kakao, names) is { } tab && tab.Element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var pattern)
                && ((SelectionItemPattern)pattern).Current.IsSelected)
                return names;
        return null;
    }

    internal static void OpenTab(QtKakao kakao, string[] names)
    {
        if (Tab(kakao, names) is { } tab) kakao.Click(tab.Box);
    }

    internal static async Task OpenFriendTabAsync(QtKakao kakao, CancellationToken ct)
    {
        var tab = Tab(kakao, FriendTab) ?? throw new InvalidOperationException("카카오톡에서 친구 탭을 찾지 못했습니다. 카카오톡 창을 열어 둔 뒤 다시 시도해 주세요.");
        kakao.Click(tab.Box);
        for (int i = 0; i < 25; i++)
        {
            await Task.Delay(200, ct);
            if (FindList(kakao) is not null) return;
            // The click did not arrive: press it the way a screen reader does (this can bring KakaoTalk to the front).
            if (i == 9 && Tab(kakao, FriendTab) is { } again && again.Element.TryGetCurrentPattern(InvokePattern.Pattern, out var press))
                ((InvokePattern)press).Invoke();
        }
        throw new InvalidOperationException("카카오톡 친구 탭으로 바꾸지 못했습니다.");
    }

    /// <summary>The button that opens the search: the upper one, an open search has another with the same name in its row.</summary>
    internal static QtKakao.Item? SearchButton(QtKakao kakao) =>
        kakao.Shown(ControlType.Button).Where(item => item.Name is "통합검색" or "통합검색 Ctrl+F" or "Search" or "Search Ctrl+F")
            .OrderBy(item => item.Box.Top).Select(item => (QtKakao.Item?)item).FirstOrDefault();

    /// <summary>The box an open search is typed in.</summary>
    internal static QtKakao.Item? SearchField(QtKakao kakao) =>
        kakao.Shown(ControlType.Edit).Where(item => item.Class.StartsWith("TextField", StringComparison.Ordinal)).Select(item => (QtKakao.Item?)item).FirstOrDefault();

    /// <summary>
    /// What closes an open search: the cross to the right of its box. The window's own close button has the same name,
    /// so only one in the same row counts. Without a cross (26.10) the button that opened it closes it.
    /// </summary>
    static QtKakao.Item? SearchCloser(QtKakao kakao)
    {
        if (SearchField(kakao) is not { } field) return null;
        int middle = field.Box.Top + field.Box.Height / 2;
        var cross = kakao.Shown(ControlType.Button)
            .Where(item => item.Name is "닫기" or "Close" && item.Box.Left >= field.Box.Right && item.Box.Top <= middle && item.Box.Bottom >= middle)
            .Select(item => (QtKakao.Item?)item).FirstOrDefault();
        return cross ?? SearchButton(kakao);
    }

    /// <summary>An open search shows its results in place of the list.</summary>
    internal static async Task CloseSearchAsync(QtKakao kakao, CancellationToken ct)
    {
        bool Open() => SearchField(kakao) is not null;
        if (!Open()) return;
        if (SearchCloser(kakao) is { } button) kakao.Click(button.Box);
        for (int i = 0; i < 16 && Open(); i++)
        {
            await Task.Delay(200, ct);
            // The click did not arrive: pressed the way a screen reader does.
            if (i == 7 && SearchCloser(kakao) is { } again && again.Element.TryGetCurrentPattern(InvokePattern.Pattern, out var press))
                ((InvokePattern)press).Invoke();
        }
        if (Open()) throw new InvalidOperationException("카카오톡 검색창이 열려 있습니다. 검색창을 닫고 다시 시도해 주세요.");
        await Task.Delay(300, ct);
    }

    // ---- walking down the list ---------------------------------------------

    sealed class Reader(QtKakao kakao, Action<FriendName> onName, CancellationToken ct, Action<string> log)
    {
        static readonly Condition RowKinds = new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button)); // the headings

        readonly int gap = (int)(20 * Native.GetDpiForWindow(kakao.Main) / 96.0);
        AutomationElement? list;
        Rectangle view;

        Point Middle => new(view.Left + view.Width / 2, view.Top + view.Height / 2);

        public async Task<ReadSummary> ReadAsync()
        {
            var walk = new QtFriendWalk(onName, log, gap);
            var rows = await ToTopAsync();
            if (rows.Count == 0)
            {
                log("  목록 안에 있는 것: " + (list is null ? "목록 없음" : Contents(list)));
                throw new InvalidOperationException("카카오톡 친구 목록을 읽지 못했습니다 (목록이 비어 있음).");
            }
            walk.Start(rows);
            double perUnit = 0; // pixels one unit of wheel moves the list: differs per PC, measured on the first step
            double reach = 1;
            int ends = 0, lost = 0, pages = 1;
            for (; pages < MaxPages && !walk.Past; pages++)
            {
                ct.ThrowIfCancellationRequested();
                // So far that the last two rows are still there on the next look.
                int want = Math.Max(3 * gap, rows[^1].Top - rows[^1].Height * 3 / 2);
                bool first = perUnit <= 0;
                int wheel = first ? FirstWheel : (int)Math.Clamp(want * reach / perUnit, LeastWheel, MostWheel);
                double asked = wheel * perUnit;
                // Only matters on a screen full of one name: moved as asked while friends are missing, else the end.
                int hint = walk.Missing ? -(int)asked : 0;
                kakao.Wheel(Middle, -wheel);
                await Task.Delay(GlideMs, ct);
                kakao.Nudge();
                var next = Look();
                var shift = QtRows.Shift(rows, next, hint);
                bool settled = false;
                // Taken as it is only when it is whole and moved as far as asked: otherwise the list is still moving.
                if (first || shift is null || !QtRows.Whole(next, gap) || -shift < 0.94 * asked)
                {
                    next = await SettledAsync();
                    shift = QtRows.Shift(rows, next, hint);
                    settled = true;
                }
                bool returned = false;
                for (int i = 0; shift is null && next.Count > 0 && i < 4; i++)
                {
                    // Scrolled past rows never seen: back up until the looks meet again.
                    returned = true;
                    kakao.Wheel(Middle, first ? LeastWheel : (int)Math.Clamp(0.45 * view.Height / perUnit, LeastWheel, MostWheel));
                    await Task.Delay(GlideMs, ct);
                    next = await SettledAsync();
                    shift = QtRows.Shift(rows, next, 0);
                }
                if (next.Count == 0) throw Changed();
                if (shift is not int moved) throw new ShiftLostException();
                if (returned)
                {
                    log($"  너무 멀리 내려가 되돌아옴 ({walk.Total}명째)");
                    if (++lost > MaxLost) throw new ShiftLostException();
                    reach = Math.Max(0.2, reach / 2);
                }
                else if (Math.Abs(moved) <= QtRows.Near)
                {
                    // The end, or the wheel was missed while KakaoTalk was busy.
                    if (++ends >= (walk.Missing ? 4 : 2)) break;
                    await Task.Delay(300, ct);
                    continue;
                }
                else if (settled && moved < -20)
                {
                    double measured = -moved / (double)wheel;
                    if (first || measured > 0.75 * perUnit && measured < 1.25 * perUnit) perUnit = measured;
                }
                ends = 0;
                walk.Advance(next, moved);
                rows = next;
            }
            log($"읽은 친구 {walk.Total}명" + (walk.Expected is int e ? $" / 카카오톡 표시 {e}명" : "") + $", 화면 {pages}번"
                + (walk.Unreadable > 0 ? $", 이름 없는 행 {walk.Unreadable}개" : "") + (walk.Holes > 0 ? $", 빈 곳 {walk.Holes}군데" : ""));
            if (!walk.SeenFriends)
            {
                if (list is not null) log("  목록 안에 있는 것: " + Contents(list));
                throw new InvalidOperationException("카카오톡 친구 목록에서 ‘친구’ 제목을 찾지 못했습니다.");
            }
            if (walk.Total == 0 && walk.Missing) throw new InvalidOperationException("카카오톡 친구 목록이 접혀 있습니다. 친구 탭에서 ‘친구’ 제목을 눌러 펼친 뒤 다시 시도해 주세요.");
            return walk.Summary;
        }

        /// <summary>Scrolls up until the list stops moving.</summary>
        async Task<List<QtRow>> ToTopAsync()
        {
            kakao.Nudge();
            var rows = await SettledAsync();
            // After a tab change the rows arrive a moment later.
            for (int i = 0; rows.Count < 2 && i < 10; i++)
            {
                await Task.Delay(300, ct);
                rows = await SettledAsync();
            }
            for (int i = 0; rows.Count > 0 && i < 60; i++)
            {
                kakao.Wheel(Middle, 30_000);
                await Task.Delay(GlideMs, ct);
                var next = await SettledAsync();
                if (next.SequenceEqual(rows)) return next;
                rows = next;
            }
            return rows;
        }

        /// <summary>Looks until two looks agree: the list glides for about 0.4 s after the wheel.</summary>
        async Task<List<QtRow>> SettledAsync()
        {
            var rows = new List<QtRow>();
            int same = 0;
            for (int i = 0; i < 14; i++)
            {
                kakao.Nudge();
                var next = Look();
                same = i > 0 && next.SequenceEqual(rows) ? same + 1 : 0;
                rows = next;
                if (same >= 2 || same == 1 && QtRows.Whole(rows, gap)) break;
                await Task.Delay(60, ct);
            }
            return rows;
        }

        /// <summary>The rows on screen now, top first. Empty when the list is not on screen.</summary>
        List<QtRow> Look()
        {
            for (int attempt = 0; ; attempt++)
            {
                try
                {
                    list ??= FindList(kakao)?.Element;
                    if (list is null) return new List<QtRow>();
                    // Measured from the list's top, so a window the user moves meanwhile does not matter.
                    view = QtKakao.BoxOf(list);
                    return QtKakao.Find(list, RowKinds)
                        .Where(item => item.Shown && item.Box is { Width: > 0, Height: > 0 } && item.Box.Bottom > view.Top && item.Box.Top < view.Bottom)
                        .Select(item => (item.Type, item.Box.Left, Row: new QtRow(item.Class, item.Name, item.Box.Top - view.Top, item.Box.Height)))
                        .Where(item => item.Row.IsHeader || item.Type == ControlType.ListItem && item.Row.Kind.StartsWith("Contact", StringComparison.Ordinal))
                        .OrderBy(item => item.Row.Top).ThenBy(item => item.Left).Select(item => item.Row).ToList();
                }
                catch (ElementNotAvailableException) when (attempt < 2) { list = null; } // KakaoTalk made the list anew
            }
        }

        /// <summary>For the log when nothing could be read: what kinds of things the list holds, without their text.</summary>
        static string Contents(AutomationElement list) =>
            string.Join(", ", QtKakao.Find(list, Condition.TrueCondition)
                .GroupBy(item => $"{item.Type.ProgrammaticName.Replace("ControlType.", "")} {item.Class}").Select(group => $"{group.Key} {group.Count()}개"));
    }
}
