namespace NineTalkDaemon;

/// <summary>
/// Looks every name that was read off the screen up in KakaoTalk's own friend search: a misread name is nobody's.
/// "그홍길동" finds no friend, "ㄱ홍길동" does. Slow (half a second to two seconds a name), but sure.
/// The name is put into the search box the way <see cref="KakaoSender"/> does it. No key is sent, so no chat opens.
/// </summary>
static class FriendNameCheck
{
    const int LookMs = 70, SameResultMs = 2000, GiveUpMs = 4500;
    // How long an empty result is waited on: three times the slowest answer so far, within these limits.
    const int NobodyMinMs = 800, NobodyFirstMs = 1500, NobodyMaxMs = 3000;
    const int TriesBeforeGivingUp = 10;

    /// <param name="known">Names already registered, found in the search before: read exactly so, they are not looked up again.</param>
    /// <param name="update">Called with a friend's index and the name as it is now known.</param>
    /// <param name="progress">Called with the number of friends looked up so far.</param>
    public static async Task RunAsync(KakaoWindow kakao, IReadOnlyList<FriendName> friends, IReadOnlySet<string> known, Action<int, FriendName> update, Action<int> progress, Action<string> log, CancellationToken ct)
    {
        if (friends.Count == 0) return;
        if (kakao.FriendSearchEdit == IntPtr.Zero || kakao.FriendSearchList == IntPtr.Zero)
            throw new InvalidOperationException("카카오톡 친구 검색창을 찾지 못했습니다.");
        ct.ThrowIfCancellationRequested();
        var s = Native.GetDpiForWindow(kakao.Main) / 96.0;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var found = new Dictionary<int, (string Name, int Rows, bool Hidden)>();
        var missed = new List<int>();
        int done = 0, corrected = 0, skipped = 0, tried = 0, searchedFound = 0, answers = 0, slowest = 0;
        bool afterMiss = false; // the last search found nobody
        Bitmap? previous = null; // what the search list showed before the current search
        int previousRows = 0;
        try
        {
            // Friends that read the same but not equally surely, or with other candidates, are told apart here.
            foreach (var same in Enumerable.Range(0, friends.Count)
                .GroupBy(i => (friends[i].Name, friends[i].Guess?.Sure, string.Join("\n", friends[i].Guess?.Candidates ?? Array.Empty<string>()))))
            {
                ct.ThrowIfCancellationRequested();
                if (!kakao.Ready || !kakao.MainShown || !kakao.FriendTabSelected) throw new InvalidOperationException("이름을 확인하는 도중 카카오톡 화면이 바뀌었습니다 (잠금/탭 이동).");
                var name = same.Key.Name;
                var guess = friends[same.First()].Guess;
                if (known.Contains(name) && guess?.Hidden != true)
                {
                    // Registered before, so the search found it then. As many rows as were read: not flagged below.
                    foreach (var i in same)
                    {
                        found[i] = (name, same.Count(), false);
                        update(i, friends[i] with { Uncertain = false });
                    }
                    skipped += same.Count();
                    progress(done += same.Count());
                    continue;
                }
                // The longest first: "한평생" is found for "ㅁ한평생" too, so the shorter one proves nothing about it.
                var candidates = guess is null ? new List<string> { name }
                    : guess.Sure ? guess.Candidates.ToList() : guess.Candidates.OrderByDescending(c => Plain(c).Length).ToList();
                string? hit = null;
                int rows = 0;
                for (int i = 0; i < candidates.Count && hit is null; i++)
                {
                    rows = await RowsAsync(candidates[i]);
                    // After a search that found nobody, this may be its result, drawn late: then it goes away again.
                    if (rows > 0 && (i > 0 || afterMiss)) rows = await StillThereAsync();
                    if (rows > 0) hit = candidates[i];
                }
                // KakaoTalk may find "초이스" for "ㅊ이스", but never "ㅊ이스" for "초이스".
                if (hit is not null && guess is { Sure: false } && hit[0] is >= 'ㄱ' and <= 'ㅎ'
                    && candidates.FirstOrDefault(c => c[0] is >= '가' and <= '힣' && Plain(c)[1..] == Plain(hit)[1..]) is string spelled)
                {
                    int spelledRows = await RowsAsync(spelled);
                    if (spelledRows > 0) (hit, rows) = (spelled, spelledRows);
                }
                afterMiss = previousRows == 0;

                if (hit is null) { missed.AddRange(same); log($"  검색에 안 나옴: {name}"); }
                else if (hit != name) { corrected++; log($"  고침: {name} → {hit}"); }
                foreach (var i in same)
                {
                    if (hit is not null) found[i] = (hit, rows, guess?.Hidden == true);
                    update(i, hit is null ? friends[i] with { Uncertain = true } : friends[i] with { Name = hit, Uncertain = guess?.Hidden == true });
                }
                progress(done += same.Count());
                if (hit is not null) searchedFound++;
                // Names skipped as registered say nothing about whether the search works.
                if (++tried == TriesBeforeGivingUp && searchedFound == 0)
                {
                    // Nobody at all is found: the search cannot be used here, which says nothing about the names.
                    foreach (var i in missed) update(i, friends[i]);
                    progress(0);
                    throw new InvalidOperationException("카카오톡 검색으로 아무도 찾지 못했습니다.");
                }
            }
            // Read more often than KakaoTalk has friends of that name: one of them is somebody else, misread.
            foreach (var same in found.GroupBy(f => f.Value.Name).Where(g => g.Count() > g.Max(f => f.Value.Rows)))
                foreach (var (i, f) in same) update(i, friends[i] with { Name = f.Name, Uncertain = true });
            log($"이름 확인: {found.Count}명 확인 (이미 등록된 이름이라 검색하지 않은 {skipped}명 포함), {corrected}개 고침, {missed.Count}명 검색에 없음, 가장 늦은 답 {slowest}ms, {clock.Elapsed.TotalSeconds:F0}초 걸림");
        }
        finally
        {
            previous?.Dispose();
            KakaoSender.CloseSearch(kakao, s);
        }

        int NobodyMs() => Math.Clamp(slowest * 3, answers < 5 ? NobodyFirstMs : NobodyMinMs, NobodyMaxMs);

        // The list may have no size while no search is open: nothing to see then.
        Bitmap Look() => Capture.Child(kakao.Main, kakao.FriendSearchList) ?? new Bitmap(1, 1);

        void Remember(Bitmap look)
        {
            previous?.Dispose();
            (previous, previousRows) = (look, FriendListReader.CountRows(look, s));
        }

        // How many friends the search shows for a text. Taken when two looks agree and it is not the last search's
        // result, which may still be there; nobody only after a longer wait, because results can come late.
        async Task<int> RowsAsync(string text)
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
                    bool unchanged = previousRows > 0 && previous is not null && FriendListReader.SamePixels(previous, now);
                    if (unchanged && ms < Math.Max(SameResultMs, NobodyMs())) continue;
                    int rows = FriendListReader.CountRows(now, s);
                    if (rows == 0 && ms < NobodyMs()) continue;
                    if (rows > 0 && !unchanged) (answers, slowest) = (answers + 1, Math.Max(slowest, ms));
                    last = null;
                    Remember(now);
                    return rows;
                }
            }
            finally { last?.Dispose(); }
        }

        async Task<int> StillThereAsync()
        {
            await Task.Delay(NobodyMs(), ct);
            Remember(Look());
            return previousRows;
        }
    }

    static string Plain(string name) => string.Concat(name.Where(c => !char.IsWhiteSpace(c)));
}
