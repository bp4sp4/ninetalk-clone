namespace NineTalkDaemon;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        // Sets PerMonitorV2 DPI awareness, so window rects and captures are in physical pixels.
        ApplicationConfiguration.Initialize();

        // Diagnostics (see README): --probe [outDir] inspects KakaoTalk read-only,
        // --replay <dir> re-runs the reader over captures saved with NINETALK_DEBUG_DIR.
        if (args.Length > 0 && args[0] == "--probe")
        {
            Probe.RunAsync(args.Length > 1 ? args[1] : "probe-output").GetAwaiter().GetResult();
            return;
        }
        if (args.Length > 1 && args[0] == "--replay")
        {
            File.WriteAllText(Path.Combine(args[1], "replay.txt"), FriendListReader.ReplayAsync(args[1]).GetAwaiter().GetResult());
            return;
        }

        // --ocr-check <file>: loads the name-reading model, runs it once and writes the outcome and which
        // Visual C++ runtime it uses. The build (desktop/scripts/build-daemon.mjs) stops when this fails.
        if (args.Length > 1 && args[0] == "--ocr-check")
        {
            var rec = PaddleRec.Shared;
            if (rec is not null)
            {
                using var blank = new Bitmap(200, 20);
                using (var g = Graphics.FromImage(blank)) g.Clear(Color.White);
                rec.Recognize(blank, new Rectangle(0, 0, 200, 20));
            }
            using var self = System.Diagnostics.Process.GetCurrentProcess();
            var runtime = self.Modules.Cast<System.Diagnostics.ProcessModule>()
                .Where(m => m.ModuleName.ToLowerInvariant() is "msvcp140.dll" or "msvcp140_1.dll" or "vcruntime140.dll" or "vcruntime140_1.dll")
                .Select(m => m.FileName).ToArray();
            File.WriteAllText(args[1], System.Text.Json.JsonSerializer.Serialize(new { loaded = rec is not null, error = PaddleRec.LoadError, runtime }));
            return;
        }

        // --send-test <name> <text> [--image <file>]... [--file <file>]... [--image-first] [--send]: one recipient through the
        // same code as POST /send. Dry-run (puts the text in and clears it, opens the image window and cancels
        // it) unless --send is given. Text "" sends only the images; "\n\n" typed in the text starts another message.
        if (args.Length > 2 && args[0] == "--send-test")
        {
            var images = new List<byte[]>();
            var files = new List<SendService.SendFile>();
            for (int i = 3; i < args.Length - 1; i++)
            {
                if (args[i] == "--image") images.Add(File.ReadAllBytes(args[i + 1]));
                if (args[i] == "--file") files.Add(new SendService.SendFile(Path.GetFileName(args[i + 1]), File.ReadAllBytes(args[i + 1])));
            }
            SendTest(args[1], args[2], dryRun: !args.Contains("--send"), new SendService.Attachments(images, files, args.Contains("--image-first")));
            return;
        }

        // --restart-test: quits and relaunches PC KakaoTalk the way "재시작 발송" does, then waits for login.
        // Sends nothing. Log: %LOCALAPPDATA%\NineTalkDaemon\restart-test.log
        if (args.Length > 0 && args[0] == "--restart-test")
        {
            AttachConsole(-1);
            var log = Path.Combine(Path.GetDirectoryName(FriendSync.LogPath)!, "restart-test.log");
            Directory.CreateDirectory(Path.GetDirectoryName(log)!);
            using var file = new StreamWriter(log, append: false) { AutoFlush = true };
            void Print(string s) { Console.WriteLine(s); file.WriteLine($"{DateTime.Now:HH:mm:ss} {s}"); }
            var started = DateTime.Now;
            KakaoWindow.Detect(out var current);
            if (KakaoWindow.RestartWouldMixAccounts())
            {
                Print("결과: 카카오톡이 여러 개 켜져 있거나 샌드박스 안에 있어 재시작하지 않음");
                return;
            }
            var window = KakaoRestart.RestartAsync(Print, current).GetAwaiter().GetResult();
            Print(window is null
                ? "결과: 실패"
                : $"결과: 로그인 상태로 다시 켜짐 ({(DateTime.Now - started).TotalSeconds:F0}초, 창 표시={window.MainShown})");
            return;
        }

        // Crashes go to errors.log too (one file for every problem).
        AppDomain.CurrentDomain.UnhandledException += (_, e) => ErrorLog.Add("PC 프로그램", "멈춤: " + e.ExceptionObject);
        Application.ThreadException += (_, e) =>
        {
            ErrorLog.Add("PC 프로그램", "오류: " + e.Exception);
            MessageBox.Show("예상하지 못한 오류가 났습니다. 기록: " + ErrorLog.LogPath + "\n\n" + e.Exception.Message, "한평생톡",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
        };
        TaskScheduler.UnobservedTaskException += (_, e) => ErrorLog.Add("PC 프로그램", "오류: " + e.Exception.GetBaseException().Message);
        ErrorLog.Add("PC 프로그램", $"시작 (버전 {HttpServer.Version})");

        // --parent-pid <pid>: started by the desktop app (desktop/main.js); exit when it exits.
        var parentIndex = Array.IndexOf(args, "--parent-pid");
        int? parentPid = parentIndex >= 0 && parentIndex + 1 < args.Length && int.TryParse(args[parentIndex + 1], out var pid) ? pid : null;
        Application.Run(new TrayContext(parentPid));
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern bool AttachConsole(int pid);

    static void SendTest(string name, string text, bool dryRun, SendService.Attachments attachments)
    {
        AttachConsole(-1);
        var log = Path.Combine(Path.GetDirectoryName(FriendSync.LogPath)!, "send-test.log");
        Directory.CreateDirectory(Path.GetDirectoryName(log)!);
        using var file = new StreamWriter(log, append: false) { AutoFlush = true };
        void Print(string s) { Console.WriteLine(s); file.WriteLine($"{DateTime.Now:HH:mm:ss} {s}"); }

        var sender = new SendService();
        sender.Log += Print;
        try
        {
            var results = sender.RunNowAsync(new() { new SendService.Recipient(1, name, string.IsNullOrWhiteSpace(text) ? Array.Empty<string>() : text.Split("\\n\\n")) }, dryRun, attachments).GetAwaiter().GetResult();
            foreach (var r in results)
                Print("결과: " + (r.Error is not null ? $"failed {r.Error}" : dryRun ? "dry-run ok (보내지 않음)" : "sent"));
        }
        catch (Exception ex) { Print("오류: " + ex.Message); }
        Print("로그: " + log);
    }
}
