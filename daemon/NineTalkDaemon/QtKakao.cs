using System.Diagnostics;
using System.Windows.Automation;

namespace NineTalkDaemon;

/// <summary>
/// The new PC KakaoTalk (KakaoTalkUI.exe, from 26.x; Qt/QML, seen on 26.11.0.552). It has no EVA child windows
/// (see <see cref="KakaoWindow"/>), but tells UI Automation what is on screen: windows MainWindow_QMLTYPE_n,
/// NormalChatWindow_…, LoginWindow…, with the rows of its lists as list items that carry the text itself.
///
/// How its windows behave (rows missing until the window is laid out again, clicks and wheel sent as window
/// messages, starting the program again to bring back a main window closed to the tray) was learned from
/// github.com/mororii/KakaoTalkUI-MCP (MIT); no code was copied.
/// </summary>
sealed class QtKakao
{
    const string ProcessName = "KakaoTalkUI";

    public IntPtr Main { get; private init; }
    public uint ProcessId { get; private init; }
    /// <summary>The main window was closed to the tray: nothing in it can be read until it is opened.</summary>
    public bool Hidden { get; private init; }
    public bool Sandboxed { get; private init; }

    // ---- finding it --------------------------------------------------------

    static HashSet<uint> Processes()
    {
        var found = new HashSet<uint>();
        foreach (var process in Process.GetProcessesByName(ProcessName))
            using (process)
                if (KakaoWindow.InThisSession(process)) found.Add((uint)process.Id);
        return found;
    }

    /// <summary>Whether the new KakaoTalk is running. Cheap: does not touch its windows.</summary>
    public static bool Running => Processes().Count > 0;

    const int KeepMs = 4000, WaitMs = 2000;
    static readonly object gate = new();
    static Task<(KakaoState State, QtKakao? Window)>? looking;
    static (KakaoState State, QtKakao? Window) last = (KakaoState.LoggedOut, null);
    static long lookedAt = long.MinValue / 2;

    /// <summary>
    /// The login state and the main window. Looking makes KakaoTalk answer questions about its whole window, and
    /// the tray and the web page ask every few seconds, so an answer is kept for a moment; <paramref name="fresh"/>
    /// looks again. Runs on another thread with a time limit: a KakaoTalk that hangs must not hang this program.
    /// </summary>
    public static KakaoState Detect(out QtKakao? window, bool fresh = false)
    {
        Task<(KakaoState State, QtKakao? Window)> look;
        lock (gate)
        {
            if (!fresh && looking is null && Environment.TickCount64 - lookedAt < KeepMs)
            {
                window = last.Window;
                return last.State;
            }
            look = looking ??= Task.Run(Look);
        }
        bool done;
        try { done = look.Wait(WaitMs); }
        catch (AggregateException) { done = true; }
        lock (gate)
        {
            if (done && ReferenceEquals(looking, look))
            {
                var found = look.IsCompletedSuccessfully ? look.Result : (KakaoState.LoggedOut, null);
                Report(found.State, found.Window, look.Exception?.GetBaseException().GetType().Name);
                (last, lookedAt, looking) = (found, Environment.TickCount64, null);
            }
            window = last.Window;
            return last.State;
        }
    }

    static (KakaoState State, QtKakao? Window) Look()
    {
        var processes = Processes();
        var windows = Native.AllTopLevelWindows()
            .Where(w => processes.Contains(w.ProcessId) && Native.ClassName(w.Window).StartsWith("Qt", StringComparison.Ordinal)).ToList();
        if (windows.Select(w => w.ProcessId).Distinct().Count() > 1) return (KakaoState.MultipleKakao, null);

        IntPtr main = 0;
        bool login = false;
        var seen = new List<string>();
        foreach (var (window, _) in windows)
        {
            if (!Native.IsWindowVisible(window)) continue;
            var name = QmlClass(window);
            seen.Add(name);
            if (name.StartsWith("MainWindow", StringComparison.Ordinal)) main = window;
            else if (name.StartsWith("LoginWindow", StringComparison.Ordinal)) login = true;
        }
        lastSeen = string.Join(", ", seen.Select(name => name.Split("_QML")[0]).Distinct());

        bool hidden = false;
        if (main == 0 && !login)
        {
            main = windows.Select(w => w.Window).FirstOrDefault(w => !Native.IsWindowVisible(w) && IsMainTitle(w));
            hidden = main != 0;
        }
        if (main == 0) return (KakaoState.LoggedOut, null);
        Native.GetWindowThreadProcessId(main, out var pid);
        var found = new QtKakao { Main = main, ProcessId = pid, Hidden = hidden, Sandboxed = KakaoWindow.InSandbox(main) };
        return (!hidden && found.IsLocked() ? KakaoState.Locked : KakaoState.Ready, found);
    }

    static bool IsMainTitle(IntPtr window)
    {
        var title = Native.WindowText(window);
        return KakaoNames.BareTitle(title, KakaoNames.TitleBox(title)) is "카카오톡" or "KakaoTalk";
    }

    internal static string QmlClass(IntPtr window)
    {
        try { return AutomationElement.FromHandle(window).Current.ClassName ?? ""; }
        catch (Exception ex) when (IsPassing(ex)) { return ""; } // closed meanwhile
    }

    /// <summary>The lock screen shows boxes for the lock code and no other box to type in.</summary>
    bool IsLocked()
    {
        var edits = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit);
        var boxes = Find(Root(), edits);
        return boxes.Count > 0 && boxes.All(box => box.IsPassword);
    }

    static string lastSeen = "";
    static string reported = "";

    /// <summary>One line in errors.log when the state changes. QML class names only: no titles, no names.</summary>
    static void Report(KakaoState state, QtKakao? window, string? error)
    {
        var now = $"{state}/{window?.ProcessId}";
        if (now == reported) return;
        reported = now;
        string version = "?";
        try
        {
            using var process = Process.GetProcessesByName(ProcessName).FirstOrDefault();
            version = process?.MainModule?.FileVersionInfo.FileVersion ?? "?";
        }
        catch { /* another user's or an elevated process */ }
        ErrorLog.Add("카카오톡", $"새 카카오톡 {version} 상태 {state}{(window?.Hidden == true ? " (창은 트레이에)" : "")}, 열린 창 [{lastSeen}]{(error is null ? "" : $", 오류 {error}")}");
    }

    // ---- reading what is on screen -----------------------------------------

    /// <summary>One thing on screen. Class: without QML's "_QMLTYPE_12" at the end.</summary>
    public readonly record struct Item(AutomationElement Element, string Class, string Name, ControlType Type, Rectangle Box, bool Shown, bool IsPassword);

    public AutomationElement Root() => AutomationElement.FromHandle(Main);

    /// <summary>Errors UI Automation gives while KakaoTalk is making or removing what was asked about.</summary>
    internal static bool IsPassing(Exception ex) =>
        ex is ElementNotAvailableException or InvalidOperationException or System.Runtime.InteropServices.COMException or ArgumentException or TimeoutException;

    public static List<Item> Find(AutomationElement root, Condition condition)
    {
        var wanted = new CacheRequest();
        wanted.Add(AutomationElement.NameProperty);
        wanted.Add(AutomationElement.ClassNameProperty);
        wanted.Add(AutomationElement.ControlTypeProperty);
        wanted.Add(AutomationElement.BoundingRectangleProperty);
        wanted.Add(AutomationElement.IsOffscreenProperty);
        wanted.Add(AutomationElement.IsPasswordProperty);
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                using (wanted.Activate())
                    return root.FindAll(TreeScope.Descendants, condition).Cast<AutomationElement>().Select(ToItem).ToList();
            }
            catch (Exception ex) when (attempt < 4 && IsPassing(ex)) { Thread.Sleep(90); }
        }
    }

    static Item ToItem(AutomationElement element)
    {
        var info = element.Cached;
        var name = info.ClassName ?? "";
        int suffix = name.IndexOf("_QML", StringComparison.Ordinal);
        return new Item(element, suffix < 0 ? name : name[..suffix], info.Name ?? "", info.ControlType, ToRectangle(info.BoundingRectangle), !info.IsOffscreen, info.IsPassword);
    }

    static Rectangle ToRectangle(System.Windows.Rect box) =>
        box.IsEmpty ? Rectangle.Empty : new Rectangle((int)box.Left, (int)box.Top, (int)box.Width, (int)box.Height);

    public static Rectangle BoxOf(AutomationElement element) => ToRectangle(element.Current.BoundingRectangle);

    /// <summary>Everything in the main window of one kind that is on screen.</summary>
    public List<Item> Shown(ControlType type) =>
        Find(Root(), new PropertyCondition(AutomationElement.ControlTypeProperty, type)).Where(item => item.Shown && item.Box is { Width: > 0, Height: > 0 }).ToList();

    // ---- using it ----------------------------------------------------------

    /// <summary>A click in the middle of something, as window messages: the mouse and the window in front stay as they are.</summary>
    public void Click(Rectangle box) => Click(Main, box);

    /// <summary>The same in another of KakaoTalk's windows (a chat).</summary>
    public static void Click(IntPtr window, Rectangle box)
    {
        var at = new Native.POINT { X = box.Left + box.Width / 2, Y = box.Top + box.Height / 2 };
        Native.ScreenToClient(window, ref at);
        FriendListReader.Click(window, at.X, at.Y);
    }

    /// <summary>A double click on a point on screen, the way Windows reports one. Each message is waited for.</summary>
    public void DoubleClick(Point at)
    {
        var point = new Native.POINT { X = at.X, Y = at.Y };
        Native.ScreenToClient(Main, ref point);
        foreach (var message in new[] { Native.WM_MOUSEMOVE, Native.WM_LBUTTONDOWN, Native.WM_LBUTTONUP, Native.WM_LBUTTONDBLCLK, Native.WM_LBUTTONUP })
        {
            bool down = message is Native.WM_LBUTTONDOWN or Native.WM_LBUTTONDBLCLK;
            Native.SendMessageTimeout(Main, message, (IntPtr)(down ? 1 : 0), Native.MakeLParam(point.X, point.Y), Native.SMTO_ABORTIFHUNG, 1000, out _);
            Thread.Sleep(30);
        }
    }

    /// <summary>Mouse wheel over a point on screen; negative scrolls down. 120 is one notch.</summary>
    public void Wheel(Point at, int delta)
    {
        if (Native.SendMessageTimeout(Main, Native.WM_MOUSEWHEEL, (IntPtr)(delta << 16), Native.MakeLParam(at.X, at.Y), Native.SMTO_ABORTIFHUNG, 2000, out _) == IntPtr.Zero)
            throw new InvalidOperationException("카카오톡이 답하지 않습니다. 카카오톡을 관리자 권한으로 켰다면 끄고 그냥 켜 주세요.");
    }

    /// <summary>
    /// Two pixels wider and back. After a scroll KakaoTalk shows the new rows but does not tell UI Automation
    /// about them until the window is laid out again.
    /// </summary>
    public void Nudge()
    {
        if (Native.IsIconic(Main) || Native.IsZoomed(Main)) return;
        var r = Native.WindowRect(Main);
        if (r.IsEmpty) return;
        Native.MoveWindow(Main, r.Left, r.Top, r.Width + 2, r.Height, true);
        Native.MoveWindow(Main, r.Left, r.Top, r.Width, r.Height, true);
    }

    /// <summary>
    /// Opens the main window when it was closed to the tray: starting the program once more makes the running one
    /// show it. It stays open afterwards (closing it again could quit KakaoTalk, depending on its settings).
    /// </summary>
    public async Task<QtKakao> OpenAsync(Action<string> log, CancellationToken ct)
    {
        if (!Hidden) return this;
        string? path = null;
        try { using var process = Process.GetProcessById((int)ProcessId); path = process.MainModule?.FileName; }
        catch { /* ended or elevated */ }
        // Started from here it would run outside the sandbox: another account.
        if (path is null || Sandboxed) throw new InvalidOperationException("카카오톡 창을 열어 둔 뒤 다시 시도해 주세요.");
        log("카카오톡 창이 트레이에 있어 여는 중");
        using (Process.Start(new ProcessStartInfo(path) { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(path) })) { }
        var state = KakaoState.Ready;
        for (int i = 0; i < 30; i++)
        {
            await Task.Delay(400, ct);
            state = Detect(out var window, fresh: true);
            if (state == KakaoState.Ready && window is { Hidden: false })
            {
                await Task.Delay(500, ct); // its list arrives a moment later
                return window;
            }
        }
        throw new InvalidOperationException(state == KakaoState.Locked
            ? "카카오톡이 잠겨 있습니다. 잠금을 푼 뒤 다시 시도해 주세요."
            : "카카오톡 창을 열지 못했습니다. 카카오톡 창을 열어 둔 뒤 다시 시도해 주세요.");
    }
}

/// <summary>Finds whichever KakaoTalk is open: the one used so far (KakaoTalk.exe) or the new one (KakaoTalkUI.exe).</summary>
static class AnyKakao
{
    /// <summary>
    /// At most one of the two windows is set. Both open at once is MultipleKakao: they can be signed in to
    /// different accounts.
    /// </summary>
    public static (KakaoState State, string? Account) Detect(out KakaoWindow? classic, out QtKakao? qt, bool fresh = false)
    {
        qt = null;
        if (!QtKakao.Running)
        {
            var state = KakaoWindow.Detect(out classic);
            return (state, classic?.Account);
        }
        classic = null;
        if (KakaoWindow.AnyOpen()) return (KakaoState.MultipleKakao, null);
        var newState = QtKakao.Detect(out qt, fresh);
        return (newState, qt?.Sandboxed == true ? "sandboxed" : null);
    }
}
