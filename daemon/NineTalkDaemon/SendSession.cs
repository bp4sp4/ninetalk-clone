namespace NineTalkDaemon;

/// <summary>What one send job carries from recipient to recipient.</summary>
sealed class SendSession
{
    public readonly Action<string> Log;
    public readonly UploadingChats Uploads;
    public readonly UserWindow User;

    /// <summary>Ctrl+V or Ctrl+T did nothing in a chat behind other windows on this PC, but did in front.</summary>
    public bool KeysNeedFront;

    /// <summary>
    /// Several photos chosen at once in the file window did not work on this PC (nothing went out): the rest of the job
    /// sends them one by one.
    /// </summary>
    public bool PhotosOneByOne;

    /// <summary>The most photos KakaoTalk puts in one bundle.</summary>
    public const int BundleMax = 30;

    /// <summary>What goes into the 파일 이름 box: one path, or several at once as "a" "b".</summary>
    public static string FileNames(IReadOnlyList<string> paths) =>
        paths.Count == 1 ? paths[0] : string.Join(" ", paths.Select(path => $"\"{path}\""));

    /// <summary>Set when the user pressed 중단. Looked at between two messages, never in the middle of one.</summary>
    public readonly CancellationToken Stop;
    public bool Stopping => Stop.IsCancellationRequested;

    public SendSession(Action<string> log, CancellationToken stop)
    {
        Log = log;
        Stop = stop;
        Uploads = new UploadingChats(log);
        User = new UserWindow(Uploads.Holds);
    }

    /// <summary>Waits before the next message to the same person. False when the user stopped the job: it must not go out.</summary>
    public async Task<bool> PauseAsync(int ms)
    {
        try { await Task.Delay(ms, Stop); }
        catch (OperationCanceledException) { /* stopped */ }
        return !Stopping;
    }

    /// <summary>
    /// A shorter wait (~1 MB/s) before the next thing goes into the same chat, so that it arrives in this order. Nothing
    /// is lost when the upload takes longer: the chat is still open.
    /// </summary>
    public static int NextStepMs(long size) => (int)Math.Min(15_000, 1000 + size / 1000);
}

/// <summary>Chats this job opened whose photos and files may still be uploading: closed once they had their time.</summary>
sealed class UploadingChats(Action<string> log)
{
    /// <summary>More chats than this are not left open at a time.</summary>
    const int Most = 6;

    /// <param name="Close">False when KakaoTalk would not close it.</param>
    readonly record struct Waiting(IntPtr Chat, DateTime Until, Func<Task<bool>> Close);
    readonly List<Waiting> chats = new();
    readonly List<IntPtr> stuck = new();
    DateTime lineBusy, last;

    /// <summary>
    /// Until when something just sent may be uploading. KakaoTalk shows no progress that can be read, and closing the chat
    /// during an upload drops it, so the chat stays open this long while the next recipients are sent to.
    /// Alone ~150 KB/s is assumed; all chats share the line, so together they get ~500 KB/s, one after another.
    /// </summary>
    /// <param name="chatUntil">Until when the same chat is uploading what went before.</param>
    public DateTime Uploading(long size, int maxMs, DateTime chatUntil)
    {
        var now = DateTime.Now;
        lineBusy = (lineBusy > now ? lineBusy : now).AddMilliseconds(size / 500);
        var alone = (chatUntil > now ? chatUntil : now).AddMilliseconds(Math.Min(maxMs, 3000 + size / 150));
        var together = lineBusy.AddSeconds(3);
        var until = alone > together ? alone : together;
        if (until > last) last = until;
        return until;
    }

    /// <summary>
    /// Waits for every upload of the job, also in chats that are not closed from here (the user had them open before, or a
    /// draft is in them): quitting KakaoTalk would drop those, too.
    /// </summary>
    public async Task WaitAllAsync(CancellationToken ct)
    {
        while (last > DateTime.Now && !ct.IsCancellationRequested) await Task.Delay(300);
    }

    /// <summary>A chat KakaoTalk would not close is still open: it may be uploading, so KakaoTalk must not be quit.</summary>
    public bool AnyStuck => stuck.Any(h => Native.IsWindow(h) && Native.IsWindowVisible(h));

    public bool Holds(IntPtr chat) => chats.Any(c => c.Chat == chat);

    public void Add(IntPtr chat, DateTime until, Func<Task<bool>> close) => chats.Add(new Waiting(chat, until, close));

    /// <summary>The chat is being sent to again: no longer closed from here. Returns until when it may be uploading.</summary>
    public DateTime? Take(IntPtr chat)
    {
        int at = chats.FindIndex(c => c.Chat == chat);
        if (at < 0) return null;
        var until = chats[at].Until;
        chats.RemoveAt(at);
        return until;
    }

    /// <summary>Closes the chats that had their time, then waits while there are too many open.</summary>
    public async Task MakeRoomAsync(CancellationToken ct)
    {
        while (true)
        {
            await CloseDueAsync();
            if (chats.Count < Most) return;
            await Task.Delay(300, ct);
        }
    }

    /// <summary>Waits for every upload and closes the chats: at the end of a job, and before KakaoTalk is restarted.</summary>
    public async Task CloseAllAsync(CancellationToken ct = default)
    {
        await CloseDueAsync();
        if (chats.Count == 0) return;
        log($"사진·파일이 다 올라가기를 기다림: 채팅창 {chats.Count}개, 길어야 {Math.Max(0, (chats.Max(c => c.Until) - DateTime.Now).TotalSeconds):F0}초");
        while (chats.Count > 0)
        {
            await Task.Delay(300, ct);
            await CloseDueAsync();
        }
    }

    async Task CloseDueAsync()
    {
        chats.RemoveAll(c => !Native.IsWindow(c.Chat)); // closed by the user, or KakaoTalk has quit
        foreach (var due in chats.Where(c => c.Until <= DateTime.Now).ToList())
        {
            // Still in the list while it closes: it is one of ours to UserWindow.
            try { if (!await due.Close()) stuck.Add(due.Chat); }
            catch (Exception ex) { log("  채팅창을 닫지 못함: " + ex.Message); }
            chats.Remove(due);
        }
    }
}

/// <summary>
/// The window the user is working in. KakaoTalk puts a chat it opens in front of it, and what the user types would then
/// go into that chat (Enter would even send it), so the user's window is put back in front.
/// </summary>
/// <param name="isOurs">Whether a chat was opened by this job.</param>
sealed class UserWindow(Func<IntPtr, bool> isOurs)
{
    IntPtr window, main, chat;
    uint processId;
    bool missed;
    readonly HashSet<IntPtr> opened = new();

    /// <summary>A window that came up for the chat being sent to, but says so nowhere (Qt leaves some without an owner).</summary>
    public void AddOurs(IntPtr h) => opened.Add(h);

    /// <summary>Somebody at the PC has this window in front.</summary>
    public static bool IsReading(IntPtr h) => Native.GetForegroundWindow() == h && Native.Idle() < TimeSpan.FromMinutes(1);

    /// <summary>Before something is opened or closed: what is in front now is the user's, unless this job put it there.</summary>
    public void Remember(uint kakaoProcessId, IntPtr kakaoMain)
    {
        processId = kakaoProcessId;
        main = kakaoMain;
        var front = Native.GetForegroundWindow();
        if (front == IntPtr.Zero) return;
        if (!IsKakao(front) || front != main && !IsSending(front, uploading: true))
        {
            window = front;
            missed = false;
            return;
        }
        // KakaoTalk brings its main window up by itself when a chat closes. Still there the next time: the user is in it.
        if (front == main && missed) window = IntPtr.Zero;
        missed = true;
    }

    /// <summary>Puts the user's window back in front if KakaoTalk went before it.</summary>
    /// <param name="sendingTo">The chat being sent to from now on.</param>
    public async Task GiveBackAsync(IntPtr sendingTo = default)
    {
        if (sendingTo != IntPtr.Zero) chat = sendingTo;
        if (!InTheWay()) return;
        await Task.Delay(60); // not in the middle of KakaoTalk's own switch: the user's window would be in front but deaf
        if (InTheWay()) Native.ToFront(window);
    }

    bool InTheWay()
    {
        if (window == IntPtr.Zero || !Native.IsWindow(window) || !Native.IsWindowVisible(window) || Native.IsIconic(window)) return false;
        var front = Native.GetForegroundWindow();
        if (front == window || !IsKakao(front)) return false;
        // Another chat in front, also one that is still uploading: the user went there by themselves.
        return front == main || IsSending(front, uploading: false);
    }

    /// <summary>The chat being sent to (uploading: or one sent to before that is still open), or a window that belongs to one (the file window, the question before a photo goes out).</summary>
    bool IsSending(IntPtr front, bool uploading)
    {
        for (int i = 0; i < 4 && front != IntPtr.Zero; i++, front = Native.GetWindow(front, Native.GW_OWNER))
            if (front == chat || opened.Contains(front) || uploading && isOurs(front)) return true;
        return false;
    }

    bool IsKakao(IntPtr h)
    {
        if (h == IntPtr.Zero) return false;
        Native.GetWindowThreadProcessId(h, out var pid);
        return pid == processId;
    }
}
