using System.Diagnostics;

namespace NineTalkDaemon;

/// <summary>
/// Quits and relaunches PC KakaoTalk ("재시작 발송": every N recipients). KakaoTalk slows down after many
/// chat windows have been opened and closed; a fresh start keeps long runs steady.
/// Needs KakaoTalk's auto-login: after the restart the daemon waits for the logged-in main window.
/// </summary>
static class KakaoRestart
{
    static readonly string[] KnownPaths =
    {
        @"C:\Program Files\Kakao\KakaoTalk\KakaoTalk.exe",
        @"C:\Program Files (x86)\Kakao\KakaoTalk\KakaoTalk.exe",
    };

    const int ReadyTimeoutSeconds = 90;

    static string? PathOf(uint processId)
    {
        try { using var process = Process.GetProcessById((int)processId); return process.MainModule?.FileName; }
        catch { return null; } // ended, another user's or an elevated process
    }

    /// <param name="current">The KakaoTalk in use. The same program is started again, also when it is a copy under
    /// another file name: the usual KakaoTalk could be signed in to another account.</param>
    /// <returns>The new KakaoTalk window once it is logged in, or null (not found, cannot quit, or no auto-login).</returns>
    public static async Task<KakaoWindow?> RestartAsync(Action<string> log, KakaoWindow? current = null)
    {
        string? path = current is null ? null : PathOf(current.ProcessId);
        var name = path is null ? "KakaoTalk" : Path.GetFileNameWithoutExtension(path);
        // Another signed-in Windows user's KakaoTalk is not ours to quit (and trying would fail the restart).
        var running = Process.GetProcessesByName(name).Where(KakaoWindow.InThisSession).ToArray();
        if (current is not null && running.All(process => process.Id != current.ProcessId))
        {
            log("  지금 쓰는 카카오톡의 실행 파일을 알 수 없어 재시작하지 못함");
            return null;
        }
        foreach (var process in running)
        {
            try { path ??= process.MainModule?.FileName; }
            catch { /* another user's or an elevated process */ }
        }
        path ??= KnownPaths.FirstOrDefault(File.Exists);
        if (path is null)
        {
            log("  카카오톡 실행 파일을 찾지 못해 재시작하지 못함");
            return null;
        }

        log("카카오톡 재시작 중…");
        foreach (var process in running)
        {
            try
            {
                process.Kill();
                process.WaitForExit(10_000);
            }
            catch (Exception ex)
            {
                // Typically KakaoTalk runs as administrator and this program does not.
                log($"  카카오톡을 끄지 못함: {ex.Message}");
                return null;
            }
        }

        // From here on KakaoTalk is closed: always start it again, even if the send was stopped meanwhile.
        await Task.Delay(2000);
        Process.Start(new ProcessStartInfo(path) { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(path) });

        var deadline = DateTime.UtcNow.AddSeconds(ReadyTimeoutSeconds);
        var last = KakaoState.NotRunning;
        while (DateTime.UtcNow < deadline)
        {
            await Task.Delay(1000);
            last = KakaoWindow.Detect(out var window);
            if (last == KakaoState.Ready && window is not null)
            {
                if (PathOf(window.ProcessId) is string now && !now.Equals(path, StringComparison.OrdinalIgnoreCase))
                {
                    log("  재시작 후 다른 카카오톡이 로그인되어 있어 멈춤 (다른 계정일 수 있음)");
                    return null;
                }
                await Task.Delay(2000); // let the friend list finish loading
                log("카카오톡 재시작 완료");
                return window;
            }
        }
        log($"  재시작 후 {ReadyTimeoutSeconds}초 안에 로그인 상태가 되지 않음 ({last}). 카카오톡 자동 로그인이 켜져 있는지 확인하세요.");
        return null;
    }
}
