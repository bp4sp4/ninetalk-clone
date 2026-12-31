namespace NineTalkDaemon;

/// <summary>Runs one friend-list read at a time in the background and keeps the last result.</summary>
sealed class FriendSync
{
    /// <summary>Per-run log (overwritten on each read): %LOCALAPPDATA%\NineTalkDaemon\last-sync.log</summary>
    public static readonly string LogPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NineTalkDaemon", "last-sync.log");

    readonly object gate = new();
    /// <summary>Held while a read or a send is started: each asks whether the other runs, so never both at once.</summary>
    internal static readonly object Starting = new();
    CancellationTokenSource? running;
    int count;
    List<FriendName> result = new();
    ReadSummary? summary;
    string? lastError;
    bool exact;
    int? shown;
    int? checkedCount;
    /// <summary>How many people of a <see cref="Search"/> were looked up; null when the list is read.</summary>
    int? searched;

    public event Action<string>? Log;

    /// <summary>Set by the tray: true while a send job runs, so the two never share the window.</summary>
    public Func<bool>? OtherBusy { get; set; }

    public bool IsRunning { get { lock (gate) return running is not null; } }

    /// <summary>account: see <see cref="KakaoWindow.Account"/>; null while reading.</summary>
    /// <param name="checking">How many names were looked up so far; null while the list itself is read.</param>
    public (string status, int count, int? checking, string? error, string? account) Status()
    {
        lock (gate)
        {
            if (running is not null) return ("GetKaoFriends", count, searched ?? checkedCount, null, null);
        }
        var (state, account) = AnyKakao.Detect(out _, out _);
        return (state.ToString(), count, null, lastError, account);
    }

    /// <summary>The last read got the names as text (the new KakaoTalk), not by recognizing pictures.</summary>
    public bool Exact { get { lock (gate) return exact; } }

    /// <summary>KakaoTalk's own number of friends, known early in a read from the bottom; null until then.</summary>
    public int? Shown { get { lock (gate) return shown; } }

    /// <summary>notChecked: names not looked up in KakaoTalk's search (the reading or the check was cut short).</summary>
    public (List<FriendName> friends, ReadSummary? summary, int notChecked) Result()
    {
        lock (gate) return (new List<FriendName>(result), summary, exact ? 0 : result.Count - (checkedCount ?? 0));
    }

    /// <summary>Starts a read. Returns null when started, otherwise the status that prevents it.</summary>
    /// <param name="moreThan">When there are more friends than this now, the list is read from its end upwards, for a caller that stops as soon as it has the new ones.</param>
    /// <param name="find">Not the list: these people are looked up in KakaoTalk's search, each by several texts until one finds somebody.</param>
    public string? TryStart(string keyword, IReadOnlyCollection<string> known, IReadOnlyList<List<string>>? find = null, int? moreThan = null)
    {
        lock (Starting)
        lock (gate)
        {
            if (running is not null) return "GetKaoFriends";
            if (OtherBusy?.Invoke() == true) return "SendMessage";
            var (state, _) = AnyKakao.Detect(out var kakao, out var qt, fresh: true);
            if (state != KakaoState.Ready || (kakao is null && qt is null)) return state.ToString();

            var cts = new CancellationTokenSource();
            running = cts;
            count = 0;
            result = new List<FriendName>();
            summary = null;
            lastError = null;
            checkedCount = null;
            shown = null;
            searched = find is null ? null : 0;
            exact = qt is not null;
            var knownNames = known.Where(n => !string.IsNullOrWhiteSpace(n)).ToHashSet(StringComparer.Ordinal);
            _ = Task.Run(() => Run(kakao, qt, keyword, knownNames, find, moreThan, cts));
            return null;
        }
    }

    public void Stop()
    {
        lock (gate) running?.Cancel();
    }

    static string Plain(string name) => string.Concat(name.Where(c => !char.IsWhiteSpace(c)));

    async Task Run(KakaoWindow? kakao, QtKakao? qt, string keyword, IReadOnlySet<string> known, IReadOnlyList<List<string>>? find, int? moreThan, CancellationTokenSource cts)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(LogPath)!);
        using var file = new StreamWriter(LogPath, append: false) { AutoFlush = true };
        void Write(string msg)
        {
            lock (file) file.WriteLine($"{DateTime.Now:HH:mm:ss} {msg}");
            Log?.Invoke(msg);
        }

        var clock = System.Diagnostics.Stopwatch.StartNew();
        Write(find is not null ? $"카카오톡 검색으로 {find.Count}명 찾기 시작" : keyword.Length == 0 ? "친구 목록 읽기 시작" : $"친구 검색 '{keyword}' 시작");
        try
        {
            if (qt is not null) Write("새 카카오톡: 이름을 글자 그대로 읽음");
            else if (FriendListReader.Precise) Write("글자 인식: 정밀 (PaddleOCR)");
            else
            {
                var reason = PaddleRec.LoadError is string error ? $"정밀 인식을 켜지 못함: {error}" : "NINETALK_OCR=windows";
                Write($"글자 인식: 예비 (Windows OCR), {reason}");
                ErrorLog.Add("친구 불러오기", $"예비 글자 인식으로 읽음, {reason}");
            }
            void Add(FriendName friend)
            {
                // Start-search keeps only names containing the keyword. Filtering here instead of typing
                // into KakaoTalk's search box means the daemon never puts focus on a box where Enter opens a chat.
                if (keyword.Length > 0 && !(friend.Guess?.Candidates ?? new[] { friend.Name }).Any(name => Plain(name).Contains(Plain(keyword), StringComparison.OrdinalIgnoreCase))) return;
                lock (gate) { result.Add(friend); count = result.Count; }
            }
            var bottomUp = moreThan is int before ? new BottomUp(before,
                number => { lock (gate) shown = number; },
                () => { lock (gate) { result.Clear(); (count, shown) = (0, null); } }) : null;
            var done = find is not null ? await FindAsync(find) : qt is not null
                ? await QtFriendReader.ReadAsync(qt, Add, bottomUp, cts.Token, Write)
                : await FriendListReader.ReadAsync(kakao!, Add, CheckAsync, bottomUp, cts.Token, Write);

            async Task<ReadSummary> FindAsync(IReadOnlyList<List<string>> people)
            {
                int unreadable = 0;
                ReadSummary Found() => new(count, null, unreadable, 0);
                if (qt is not null)
                {
                    var sender = new QtSender(qt, new SendSession(Write, cts.Token));
                    var wanted = people.SelectMany(texts => texts).ToList();
                    await sender.WhileSearchingAsync(() => LookUpAsync(text => sender.FindAsync(text, wanted)));
                }
                else
                {
                    await FriendListReader.OnFriendTabAsync(kakao!, async () =>
                    {
                        using (var search = new FriendSearch(kakao!, cts.Token)) 
                            await LookUpAsync(async text =>
                            {
                                var took = System.Diagnostics.Stopwatch.StartNew();
                                var hits = await search.FindAsync(text);
                                Write($"  찾기: 나온 친구 {hits.Count}명, 이름 못 읽음 {hits.Count(hit => hit is null)}명, {took.ElapsedMilliseconds}ms"); // no names
                                return hits;
                            });
                        // What was read off the screen is looked up as a whole, like the names of the list.
                        await CheckAsync(Found());
                    }, cts.Token);
                }
                return Found();

                async Task LookUpAsync(Func<string, Task<List<FriendName?>>> search)
                {
                    // Friends who should be there first: a search that does not answer would say of everybody that they are not.
                    bool works = known.Count == 0;
                    foreach (var name in known.Take(3))
                        if (works = (await search(name)).Count > 0) break;
                    foreach (var texts in people)
                    {
                        foreach (var text in texts)
                        {
                            var hits = await search(text);
                            unreadable += hits.Count(hit => hit is null);
                            // The same friend may come up for two people: only as often as one search shows the name.
                            foreach (var same in hits.OfType<FriendName>().GroupBy(hit => hit.Name))
                            {
                                int here;
                                lock (gate) here = result.Count(friend => friend.Name == same.Key);
                                foreach (var friend in same.Skip(here)) Add(friend);
                            }
                            works |= hits.Count > 0;
                            // One of this person's: found by an earlier text perhaps, but shown only now.
                            if (hits.Any(hit => hit is null || (hit.Guess?.Candidates ?? new[] { hit.Name }).Any(name => texts.Any(one => KakaoNames.Holds(name, one))))) break;
                        }
                        lock (gate) searched++;
                    }
                    if (!works) throw new InvalidOperationException("카카오톡 검색에 이미 등록된 친구도 나오지 않습니다. 카카오톡 창을 확인한 뒤 다시 시도해 주세요.");
                }
            }

            async Task CheckAsync(ReadSummary read)
            {
                List<FriendName> names;
                lock (gate)
                {
                    (summary, checkedCount) = (read, 0);
                    names = new List<FriendName>(result);
                }
                Write($"카카오톡 검색으로 이름 {names.Count}개 확인 시작");
                try
                {
                    await FriendNameCheck.RunAsync(kakao!, names, known,
                        (i, name) => { lock (gate) result[i] = name; }, n => { lock (gate) checkedCount = n; }, Write, cts.Token);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    // What was read still stands; the names not looked up keep the doubts of the reading.
                    Write("이름 확인이 멈춤: " + ex.Message);
                    ErrorLog.Add("친구 불러오기", "이름 확인이 멈춤: " + ex.Message);
                }
            }
            lock (gate) summary = done;
            Write($"친구 {count}명 읽음, {clock.Elapsed.TotalSeconds:F0}초 걸림");
            if (done.Unreadable > 0 || done.Expected is int heading && done.Read + done.Unreadable < heading)
                ErrorLog.Add("친구 불러오기", $"읽은 친구 {done.Read}명, 카카오톡 표시 {done.Expected?.ToString() ?? "?"}명, 못 읽은 행 {done.Unreadable}개 (자세한 것은 last-sync.log)");
        }
        catch (OperationCanceledException)
        {
            Write($"중단됨 ({count}명까지 읽음)");
        }
        catch (Exception ex)
        {
            lock (gate) lastError = ex.Message;
            Write("오류: " + ex.Message);
            ErrorLog.Add("친구 불러오기", $"{count}명 읽고 멈춤: {ex.Message}");
        }
        finally
        {
            lock (gate) { running = null; }
            cts.Dispose();
        }
    }
}

/// <summary>
/// Reads the friends from the end of the list upwards, after the look at its top that shows how many there are. Only when
/// they are more than MoreThan: else nobody new is waited for (or the number was misread), and the list is read from the top.
/// Shown: called with that number. Restart: it did not work out, what was read is dropped and the list is read from the top.
/// </summary>
sealed record BottomUp(int MoreThan, Action<int> Shown, Action Restart);
