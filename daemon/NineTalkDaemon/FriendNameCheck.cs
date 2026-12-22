namespace NineTalkDaemon;

/// <summary>
/// Looks every name that was read off the screen up in KakaoTalk's own friend search: a misread name is nobody's.
/// "그홍길동" finds no friend, "ㄱ홍길동" does. Slow (half a second to two seconds a name), but sure.
/// The name is put into the search box the way <see cref="KakaoSender"/> does it. No key is sent, so no chat opens.
/// </summary>
static class FriendNameCheck
{
    const int TriesBeforeGivingUp = 10;

    /// <param name="known">Names already registered, found in the search before: read exactly so, they are not looked up again.</param>
    /// <param name="update">Called with a friend's index and the name as it is now known.</param>
    /// <param name="progress">Called with the number of friends looked up so far.</param>
    public static async Task RunAsync(KakaoWindow kakao, IReadOnlyList<FriendName> friends, IReadOnlySet<string> known, Action<int, FriendName> update, Action<int> progress, Action<string> log, CancellationToken ct)
    {
        if (friends.Count == 0) return;
        ct.ThrowIfCancellationRequested();
        using var search = new FriendSearch(kakao, ct);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var found = new Dictionary<int, (string Name, int Rows, bool Hidden)>();
        var missed = new List<int>();
        int done = 0, corrected = 0, skipped = 0, tried = 0, searchedFound = 0;
        bool afterMiss = false; // the last search found nobody
        // Friends that read the same but not equally surely, or with other candidates, are told apart here.
        foreach (var same in Enumerable.Range(0, friends.Count)
            .GroupBy(i => (friends[i].Name, friends[i].Guess?.Sure, string.Join("\n", friends[i].Guess?.Candidates ?? Array.Empty<string>()))))
        {
            ct.ThrowIfCancellationRequested();
            search.Check();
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
                rows = await search.RowsAsync(candidates[i]);
                // After a search that found nobody, this may be its result, drawn late: then it goes away again.
                if (rows > 0 && (i > 0 || afterMiss)) rows = await search.StillThereAsync();
                if (rows > 0) hit = candidates[i];
            }
            // KakaoTalk may find "초이스" for "ㅊ이스", but never "ㅊ이스" for "초이스".
            if (hit is not null && guess is { Sure: false } && hit[0] is >= 'ㄱ' and <= 'ㅎ'
                && candidates.FirstOrDefault(c => c[0] is >= '가' and <= '힣' && Plain(c)[1..] == Plain(hit)[1..]) is string spelled)
            {
                int spelledRows = await search.RowsAsync(spelled);
                if (spelledRows > 0) (hit, rows) = (spelled, spelledRows);
            }
            afterMiss = search.Rows == 0;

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
        log($"이름 확인: {found.Count}명 확인 (이미 등록된 이름이라 검색하지 않은 {skipped}명 포함), {corrected}개 고침, {missed.Count}명 검색에 없음, 가장 늦은 답 {search.Slowest}ms, {clock.Elapsed.TotalSeconds:F0}초 걸림");
    }

    static string Plain(string name) => string.Concat(name.Where(c => !char.IsWhiteSpace(c)));
}
