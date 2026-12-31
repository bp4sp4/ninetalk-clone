namespace NineTalkDaemon;

/// <summary>
/// The friend search of the old KakaoTalk, open while this is. A text is put into it the way <see cref="KakaoSender"/>
/// does it. No key is sent, so no chat opens.
/// </summary>
sealed class FriendSearch : IDisposable
{
    const int LookMs = 70, SameResultMs = 2000, GiveUpMs = 4500;
    // How long an empty result is waited on: three times the slowest answer so far, within these limits.
    const int NobodyMinMs = 800, NobodyFirstMs = 1500, NobodyMaxMs = 3000;

    readonly KakaoWindow kakao;
    readonly CancellationToken ct;
    readonly double s;
    Bitmap? previous; // what the search list showed last
    int answers;
    string lastText = "";

    public FriendSearch(KakaoWindow kakao, CancellationToken ct)
    {
        if (kakao.FriendSearchEdit == IntPtr.Zero || kakao.FriendSearchList == IntPtr.Zero)
            throw new InvalidOperationException("카카오톡 친구 검색창을 찾지 못했습니다.");
        (this.kakao, this.ct) = (kakao, ct);
        s = Native.GetDpiForWindow(kakao.Main) / 96.0;
    }

    /// <summary>How many friends the last search showed.</summary>
    public int Rows { get; private set; }
    /// <summary>The longest KakaoTalk took to show somebody.</summary>
    public int Slowest { get; private set; }

    public void Dispose()
    {
        previous?.Dispose();
        KakaoSender.CloseSearch(kakao, s);
    }

    /// <summary>Throws when the search cannot be used any more.</summary>
    public void Check()
    {
        if (!kakao.Ready || !kakao.MainShown || !kakao.FriendTabSelected) throw new InvalidOperationException("이름을 확인하는 도중 카카오톡 화면이 바뀌었습니다 (잠금/탭 이동).");
    }

    int NobodyMs() => Math.Clamp(Slowest * 3, answers < 5 ? NobodyFirstMs : NobodyMinMs, NobodyMaxMs);

    // The list may have no size while no search is open: nothing to see then.
    Bitmap Look() => Capture.Child(kakao.Main, kakao.FriendSearchList) ?? new Bitmap(1, 1);

    void Remember(Bitmap look)
    {
        previous?.Dispose();
        (previous, Rows) = (look, FriendListReader.CountRows(look, s));
    }

    /// <summary>
    /// How many friends the search shows for a text. Taken when two looks agree and it is not the last search's
    /// result, which may still be there; nobody only after a longer wait, because results can come late.
    /// </summary>
    public async Task<int> RowsAsync(string text)
    {
        // Looked at again, not kept from the last search: pictures may have been drawn since.
        Remember(Look());
        Native.SetText(kakao.FriendSearchEdit, text);
        var waited = System.Diagnostics.Stopwatch.StartNew();
        Bitmap? last = null;
        try
        {
            while (true)
            {
                await Task.Delay(LookMs, ct);
                var now = Look();
                bool still = last is not null && FriendListReader.SamePixels(last, now);
                last?.Dispose();
                last = now;
                int ms = (int)waited.ElapsedMilliseconds;
                if (!still && ms < GiveUpMs) continue;
                bool unchanged = Rows > 0 && previous is not null && FriendListReader.SamePixels(previous, now);
                if (unchanged && ms < Math.Max(SameResultMs, NobodyMs())) continue;
                int rows = FriendListReader.CountRows(now, s);
                if (rows == 0 && ms < NobodyMs()) continue;
                if (rows > 0 && !unchanged) (answers, Slowest) = (answers + 1, Math.Max(Slowest, ms));
                last = null;
                Remember(now);
                return rows;
            }
        }
        finally { last?.Dispose(); }
    }

    public async Task<int> StillThereAsync()
    {
        await Task.Delay(NobodyMs(), ct);
        Remember(Look());
        return Rows;
    }

    /// <summary>The friends the search shows for a text; null for one whose name could not be read.</summary>
    public async Task<List<FriendName?>> FindAsync(string text)
    {
        ct.ThrowIfCancellationRequested();
        Check();
        bool afterMiss = Rows == 0;
        var before = lastText;
        lastText = text;
        // After a search that found nobody, this may be its result, drawn late: then it goes away again, and is what
        // that search was for.
        if (await RowsAsync(text) > 0 && afterMiss)
        {
            using var late = new Bitmap(previous!);
            if (await StillThereAsync() == 0 && before.Length > 0) return FriendListReader.ReadFound(late, s, before);
        }
        return previous is null ? new List<FriendName?>() : FriendListReader.ReadFound(previous, s, text);
    }
}
