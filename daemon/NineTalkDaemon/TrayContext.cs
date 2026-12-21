namespace NineTalkDaemon;

/// <summary>System tray icon that hosts the local HTTP server.</summary>
sealed class TrayContext : ApplicationContext
{
    readonly NotifyIcon icon;
    readonly FriendSync sync = new();
    readonly SendService sender = new();
    readonly HttpServer? server;
    readonly ToolStripMenuItem statusItem = new("상태 확인 중...") { Enabled = false };
    readonly ToolStripMenuItem lastLogItem = new("") { Enabled = false, Visible = false };
    readonly System.Windows.Forms.Timer timer = new() { Interval = 2000 };
    /// <summary>The desktop app that started this daemon (--parent-pid); when it is gone, exit too.</summary>
    readonly System.Diagnostics.Process? parent;

    public TrayContext(int? parentPid = null)
    {
        if (parentPid is int pid)
        {
            try { parent = System.Diagnostics.Process.GetProcessById(pid); }
            catch (ArgumentException) { } // already gone: run standalone
        }

        var menu = new ContextMenuStrip();
        menu.Items.Add(statusItem);
        menu.Items.Add(lastLogItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("친구 읽기 중단", null, (_, _) => sync.Stop());
        menu.Items.Add("발송 중단", null, (_, _) => sender.Stop());
        // The app starts it again a moment later (desktop/main.js).
        menu.Items.Add(parent is null ? "종료" : "PC 프로그램 다시 시작", null, (_, _) => ExitByHand());

        icon = new NotifyIcon
        {
            // The app icon embedded in the exe (ApplicationIcon in the .csproj), so the tray shows the brand.
            Icon = TrayIcon(),
            Text = "한평생톡",
            ContextMenuStrip = menu,
            Visible = true,
        };

        var ui = SynchronizationContext.Current!;
        void ShowLog(string msg) => ui.Post(_ => { lastLogItem.Text = msg.Length > 60 ? msg[..60] + "…" : msg; lastLogItem.Visible = true; }, null);
        sync.Log += ShowLog;
        sender.Log += ShowLog;
        // A friend read and a send job both drive the KakaoTalk window, so only one runs at a time.
        sync.OtherBusy = () => sender.IsRunning;
        sender.OtherBusy = () => sync.IsRunning;

        try
        {
            server = new HttpServer(sync, sender);
            server.ShutdownRequested += () => ui.Post(_ => ExitThread(), null);
            server.Start();
        }
        catch (Exception ex)
        {
            MessageBox.Show($"localhost:{HttpServer.Port} 포트를 열지 못했습니다.\n다른 프로그램(mock-daemon 등)이 쓰고 있는지 확인하세요.\n\n{ex.Message}",
                "한평생톡", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }

        timer.Tick += (_, _) =>
        {
            if (parent is { HasExited: true }) { ExitThread(); return; }
            RefreshStatus();
        };
        timer.Start();
        RefreshStatus();
    }

    static Icon TrayIcon()
    {
        try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application; }
        catch { return SystemIcons.Application; }
    }

    void RefreshStatus()
    {
        var (status, count, checking, _, _) = sync.Status();
        if (sender.IsRunning) (status, count) = (sender.Status, sender.Processed);
        var label = status switch
        {
            "SendMessage" => $"발송 중 ({count}명 처리)",
            "FinishingSend" => "보낸 사진·파일이 올라가는 중",
            "Ready" => "카카오톡 준비됨",
            "GetKaoFriends" => checking is int n ? $"이름 확인 중 ({n}/{count}명)" : $"친구 읽는 중 ({count}명)",
            "NotRunning" => "카카오톡 꺼짐",
            "LoggedOut" => "카카오톡 로그아웃",
            "Locked" => "카카오톡 잠금",
            "MultipleKakao" => "카카오톡이 여러 개 켜짐",
            _ => status,
        };
        statusItem.Text = server is null ? "서버 시작 실패" : $"{label} · localhost:{HttpServer.Port}";
        icon.Text = $"한평생톡 - {label}";
    }

    /// <summary>Not in the middle of a message: whether it went out could not be told afterwards.</summary>
    void ExitByHand()
    {
        if (sender.IsRunning && sender.Status == "SendMessage")
            MessageBox.Show("지금 메시지를 보내는 중입니다.\n'발송 중단'을 누르고 잠시 뒤에 다시 눌러 주세요.", "한평생톡", MessageBoxButtons.OK, MessageBoxIcon.Information);
        else ExitThread();
    }

    protected override void ExitThreadCore()
    {
        timer.Stop();
        sync.Stop();
        sender.Stop();
        // Gives the friend read a moment to empty KakaoTalk's search box. The app waits 3 s for this program.
        SpinWait.SpinUntil(() => !sync.IsRunning, 2000);
        server?.Dispose();
        icon.Visible = false;
        icon.Dispose();
        base.ExitThreadCore();
    }
}
