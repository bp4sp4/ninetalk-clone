using System.Diagnostics;

namespace NineTalkDaemon;

/// <summary>
/// Handles to the PC KakaoTalk main window and the views inside it.
/// KakaoTalk (EVA UI toolkit) names its child windows "ViewName_0x{hwnd}", e.g.
/// OnlineMainView_0x000104dc > ContactListView_0x000104de > ContactListCtrl_0x000104e6.
/// </summary>
public sealed class KakaoWindow
{
    public IntPtr Main { get; private init; }
    public IntPtr OnlineView { get; private init; }
    public IntPtr LockView { get; private init; }
    public IntPtr ContactView { get; private init; }
    public IntPtr ContactList { get; private init; }
    public IntPtr ChatRoomView { get; private init; }
    public IntPtr FriendSearchEdit { get; private init; }   // Edit inside ContactListView
    public IntPtr FriendSearchList { get; private init; }   // SearchListCtrl inside ContactListView
    public uint ProcessId { get; private init; }

    /// <summary>Runs inside Sandboxie: class names and titles carry its marks (see <see cref="KakaoNames"/>).</summary>
    public bool Sandboxed { get; private init; }
    /// <summary>Sandboxie marks titles here (it can be set not to): seen on the main window's title.</summary>
    bool MarkedTitles { get; init; }
    string? TitleBox { get; init; }

    /// <summary>
    /// What the user should know about the account in use (GET /status "kakao_account"): "sandboxed" (only a
    /// sandboxed KakaoTalk is running), "plain_of_several" (one in a sandbox is open too, and not used), or null.
    /// </summary>
    public string? Account { get; private set; }

    const string MainClass = "EVA_Window_Dblclk";

    /// <summary>A KakaoTalk window's title without Sandboxie's marks.</summary>
    public string Title(IntPtr hwnd)
    {
        var title = Native.WindowText(hwnd);
        return MarkedTitles ? KakaoNames.BareTitle(title, TitleBox) : title;
    }

    KakaoState State =>
        LockView != IntPtr.Zero && Native.HasVisibleStyle(LockView) ? KakaoState.Locked
        : OnlineView != IntPtr.Zero && Native.HasVisibleStyle(OnlineView) ? KakaoState.Ready
        : KakaoState.LoggedOut;

    /// <summary>
    /// Everything that is KakaoTalk on this desktop: its main windows, and its processes sorted by whether they
    /// run in a sandbox. Only processes with a KakaoTalk window (the login screen is one), so a helper process
    /// without any is not taken for a second KakaoTalk; NoWindow says there are only such ones. Main windows are found by what they hold, not by the program's file name, so a copy
    /// under another name (one way to run two accounts) is found too.
    /// </summary>
    sealed record Found(List<KakaoWindow> Mains, HashSet<uint> Plain, HashSet<uint> Sandboxed, HashSet<uint> NoWindow);

    static Found FindAll()
    {
        var windows = Native.AllTopLevelWindows();
        // A process of another signed-in Windows user has no window here and cannot be used: not counted.
        var processes = new HashSet<uint>();
        foreach (var process in Process.GetProcessesByName("KakaoTalk"))
            using (process)
                if (InThisSession(process)) processes.Add((uint)process.Id);

        var mains = windows.Where(w => Native.ClassName(w.Window) == MainClass)
            .Select(w => FromMain(w.Window)).OfType<KakaoWindow>().ToList();
        foreach (var main in mains) processes.Add(main.ProcessId);

        var withWindow = new HashSet<uint>();
        var sandboxed = new HashSet<uint>();
        foreach (var (window, pid) in windows)
        {
            if (!processes.Contains(pid) || !Native.ClassName(window).StartsWith("EVA_")) continue;
            withWindow.Add(pid);
            if (InSandbox(window)) sandboxed.Add(pid);
        }
        return new Found(mains, withWindow.Where(pid => !sandboxed.Contains(pid)).ToHashSet(), sandboxed,
            processes.Where(pid => !withWindow.Contains(pid)).ToHashSet());
    }

    internal static bool InSandbox(IntPtr window) =>
        KakaoNames.BoxName(Native.RawClassName(window)) is not null || KakaoNames.HasSandboxMarks(Native.WindowText(window));

    static readonly int OurSession = OwnSession();
    static int OwnSession() { using var self = Process.GetCurrentProcess(); return self.SessionId; }

    /// <summary>Whether a process belongs to the Windows user signed in here (not one switched away from).</summary>
    public static bool InThisSession(Process process)
    {
        try { return process.SessionId == OurSession; }
        catch { return true; } // it just ended, or may not be asked: judged by its windows
    }

    /// <summary>Whether a KakaoTalk of this kind has a window (a login screen counts).</summary>
    internal static bool AnyOpen()
    {
        var found = FindAll();
        return found.Plain.Count + found.Sandboxed.Count > 0;
    }

    /// <summary>More than one KakaoTalk is open (a login screen counts), or one is sandboxed: quitting and starting
    /// KakaoTalk again could close, or come back as, the other account.</summary>
    public static bool RestartWouldMixAccounts()
    {
        var found = FindAll();
        return found.Sandboxed.Count > 0 || found.Plain.Count > 1;
    }

    /// <summary>
    /// Finds the main window and judges the login state. Read-only: sends no messages.
    /// Every KakaoTalk window is looked at (chat windows have the same class as the main window) and the best
    /// state wins: Ready over Locked over LoggedOut, so one odd window cannot make KakaoTalk look logged out.
    /// With several KakaoTalks, <see cref="AccountPick"/> decides which one is used.
    /// When KakaoTalk is not found Ready, what was seen is written to kakao-detect.log (see Diagnose).
    /// </summary>
    public static KakaoState Detect(out KakaoWindow? window)
    {
        var found = FindAll();
        var (state, index) = AccountPick.Choose(
            found.Mains.Select(m => new AccountPick.Account(m.ProcessId, m.Sandboxed, m.State)).ToList(),
            found.Plain.Count > 0 || (found.NoWindow.Count > 0 && found.Sandboxed.Count == 0), found.Sandboxed.Count > 0);
        window = index < 0 ? null : found.Mains[index];
        if (window is not null)
            window.Account = window.Sandboxed ? "sandboxed" : found.Sandboxed.Count > 0 ? "plain_of_several" : null;
        if (state == KakaoState.Ready) lastDiagnosedState = null; // a later problem is new again and gets logged
        else Diagnose(state, found);
        return state;
    }

    public static readonly string DiagnosePath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NineTalkDaemon", "kakao-detect.log");
    static long lastDiagnoseTicks = long.MinValue / 2;
    static KakaoState? lastDiagnosedState;

    /// <summary>
    /// Writes what was seen when KakaoTalk is not Ready (when the state changes, otherwise at most once a minute;
    /// appended, the last 300 lines kept, so the moment it went wrong is not overwritten): processes, and per
    /// top-level window its class, visibility, title length (titles of chat windows are friends' names, so only
    /// their length) and which KakaoTalk views it holds.
    /// </summary>
    static void Diagnose(KakaoState state, Found found)
    {
        // TickCount64: a clock set back must not stop the log.
        if (state == lastDiagnosedState && Environment.TickCount64 - lastDiagnoseTicks < 60_000) return;
        if (state != lastDiagnosedState)
            ErrorLog.Add("카카오톡", state == KakaoState.MultipleKakao
                ? "카카오톡 계정이 여러 개 켜져 있어 어느 계정인지 정할 수 없음 (자세한 것은 kakao-detect.log)"
                : $"카카오톡 상태 {state} (로그인된 메인 창을 찾지 못함, 자세한 것은 kakao-detect.log)");
        lastDiagnoseTicks = Environment.TickCount64;
        lastDiagnosedState = state;
        try
        {
            var pids = found.Plain.Concat(found.Sandboxed).Concat(found.NoWindow).ToList();
            var lines = new List<string> { $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} 판정: {state}, 카카오톡 {found.Plain.Count}개, 샌드박스 안 카카오톡 {found.Sandboxed.Count}개" };
            foreach (var pid in pids)
            {
                string path;
                try { using var process = Process.GetProcessById((int)pid); path = process.MainModule?.FileName ?? "?"; }
                catch (Exception ex) { path = $"(경로를 읽을 수 없음: {ex.Message})"; }
                lines.Add($"프로세스 {pid}{(found.Sandboxed.Contains(pid) ? " (샌드박스)" : "")}: {path}");
                foreach (var top in Native.TopLevelWindows(pid))
                {
                    var views = Native.ChildWindows(top).Select(Native.WindowText)
                        .Select(name => name.Split('_')[0])
                        .Where(name => name is "OnlineMainView" or "LockModeView" or "ContactListView" or "ChatRoomListView")
                        .Distinct();
                    lines.Add($"  창 0x{top:X} {Native.RawClassName(top)} 보임={Native.IsWindowVisible(top)} 최소화={Native.IsIconic(top)} "
                        + $"제목 {Native.WindowText(top).Length}자 뷰=[{string.Join(", ", views)}]");
                }
            }
            Directory.CreateDirectory(Path.GetDirectoryName(DiagnosePath)!);
            var kept = File.Exists(DiagnosePath) ? File.ReadAllLines(DiagnosePath).TakeLast(Math.Max(0, 300 - lines.Count)) : Enumerable.Empty<string>();
            File.WriteAllLines(DiagnosePath, kept.Concat(lines).ToList());
        }
        catch { /* diagnostics only */ }
    }

    static KakaoWindow? FromMain(IntPtr main)
    {
        IntPtr online = 0, locked = 0, contactView = 0, contactList = 0, chatView = 0, searchEdit = 0, searchList = 0;
        foreach (var child in Native.ChildWindows(main))
        {
            var name = Native.WindowText(child);
            if (name.StartsWith("OnlineMainView_")) online = child;
            else if (name.StartsWith("LockModeView_")) locked = child;
            else if (name.StartsWith("ContactListView_")) contactView = child;
            else if (name.StartsWith("ContactListCtrl_")) contactList = child;
            else if (name.StartsWith("ChatRoomListView_")) chatView = child;
        }
        if (online == 0 && locked == 0) return null;
        if (contactView != 0)
            foreach (var child in Native.ChildWindows(contactView))
            {
                if (Native.GetParent(child) != contactView) continue;
                if (Native.ClassName(child) == "Edit") searchEdit = child;
                else if (Native.WindowText(child).StartsWith("SearchListCtrl_")) searchList = child;
            }
        Native.GetWindowThreadProcessId(main, out var pid);
        return new KakaoWindow
        {
            Sandboxed = InSandbox(main), MarkedTitles = KakaoNames.HasSandboxMarks(Native.WindowText(main)), TitleBox = KakaoNames.TitleBox(Native.WindowText(main)),
            Main = main, OnlineView = online, LockView = locked,
            ContactView = contactView, ContactList = contactList, ChatRoomView = chatView,
            FriendSearchEdit = searchEdit, FriendSearchList = searchList, ProcessId = pid,
        };
    }

    public bool MainShown => Native.IsWindowVisible(Main) && !Native.IsIconic(Main);

    public bool Ready => Native.IsWindow(Main)
        && OnlineView != IntPtr.Zero && Native.HasVisibleStyle(OnlineView)
        && !(LockView != IntPtr.Zero && Native.HasVisibleStyle(LockView));

    /// <summary>True when the friend tab (not the chat or more tab) is the selected view.</summary>
    public bool FriendTabSelected => ContactView != IntPtr.Zero && Native.HasVisibleStyle(ContactView);

    public bool ChatTabSelected => ChatRoomView != IntPtr.Zero && Native.HasVisibleStyle(ChatRoomView);
}
