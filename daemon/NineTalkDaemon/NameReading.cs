using System.Text.RegularExpressions;

namespace NineTalkDaemon;

/// <summary>One recognized letter. P: how sure the recognizer was. X: its middle, in pixels from the first ink of the name.
/// Others: what else it may be, likeliest first.</summary>
readonly record struct Letter(string Text, float P, double X, IReadOnlyList<string> Others);

/// <summary>
/// What a name on screen says. Sure: nothing about the reading is doubtful. Hidden: there is something in it the
/// recognizer has no letter for (♥), so no candidate can be the whole name. Candidates: First and what else it may be.
/// </summary>
sealed record NameGuess(string First, bool Sure, bool Hidden, IReadOnlyList<string> Candidates);

/// <summary>
/// Decides a name from several readings of the same picture. No Windows calls. Tried on 2,000 made-up names in four
/// fonts: one reading alone, judged by its mean confidence, was sure of about one wrong name in ten ("ㄱ홍길동" read
/// as "그홍길동" at 0.9); this, with KakaoTalk's own search as the judge (<see cref="FriendNameCheck"/>), of one in 2,000.
/// </summary>
static class NameReading
{
    const float SureP = 0.6f, DoubtfulP = 0.9f;
    const int MaxCandidates = 10;
    // Blank columns between two letters, as a part of the text height, that make a space. The recognizer drops spaces.
    const double Space = 0.2, PairSpace = 0.35, MaybeFrom = 0.14, MaybeTo = 0.36;

    /// <summary>A lone consonant before a name (staff sort their list with it) is read as one of these.</summary>
    static readonly Dictionary<string, string> Lone = new()
    {
        ["그"] = "ㄱ", ["7"] = "ㄱ", ["T"] = "ㄱ", ["→"] = "ㄱ", ["크"] = "ㅋㄱ", ["L"] = "ㄴ", ["느"] = "ㄴ", ["드"] = "ㄷ", ["2"] = "ㄹ", ["르"] = "ㄹ",
        ["므"] = "ㅁ", ["브"] = "ㅂ", ["스"] = "ㅅ", ["으"] = "ㅇ", ["o"] = "ㅇ", ["O"] = "ㅇ", ["0"] = "ㅇ", ["°"] = "ㅇ", ["즈"] = "ㅈ",
        ["츠"] = "ㅊㅋ", ["초"] = "ㅊ", ["÷"] = "ㅊ", ["ㄷ"] = "ㅌ", ["E"] = "ㅌ", ["트"] = "ㅌ", ["프"] = "ㅍ", ["표"] = "ㅍ", ["Ⅱ"] = "ㅍ",
        ["흐"] = "ㅎ", ["능"] = "ㅎ", ["승"] = "ㅎ", ["농"] = "ㅎ", ["층"] = "ㅎ", ["긍"] = "ㅎ", ["궁"] = "ㅎ", ["충"] = "ㅎ",
    };
    const string Surnames = "김이박최정강조윤장임한오서신권황안송류전홍고문양손배백허유남심노하곽성차주우구민나진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모";
    static readonly Regex OddEnd = new(@"[^가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9()\[\]{}.,_\-/&+:;!?'""~@#%*=<>|]$", RegexOptions.Compiled);

    static bool IsSyllable(char c) => c is >= '가' and <= '힣';
    static bool IsLone(string letter) => letter is [>= 'ㄱ' and <= 'ㅎ'];
    static string Join(IEnumerable<string> letters) => string.Concat(letters);

    /// <param name="runs">The readings, the most trusted way of cutting first; letters without spaces.</param>
    /// <param name="ink">For each pixel column from the first ink of the name to the last: whether anything is drawn there.</param>
    public static NameGuess? Decide(IReadOnlyList<IReadOnlyList<Letter>> runs, bool[] ink, int height)
    {
        var texts = runs.Select(run => Join(run.Select(l => l.Text))).ToList();
        var order = Enumerable.Range(0, runs.Count).Where(i => runs[i].Count > 0).OrderByDescending(i => texts.Count(text => text == texts[i])).Select(i => runs[i]).ToList();
        var best = order.FirstOrDefault();
        if (best is null) return null;

        string Spaced(IReadOnlyList<Letter> run, Func<int, string> letter, bool otherWay = false)
        {
            var name = new System.Text.StringBuilder(letter(0));
            for (int i = 1; i < run.Count; i++)
            {
                int blank = 0, widest = 0;
                for (int x = Math.Max(0, (int)Math.Floor(run[i - 1].X)); x <= Math.Min(ink.Length - 1, (int)Math.Ceiling(run[i].X)); x++)
                    widest = Math.Max(widest, blank = ink[x] ? 0 : blank + 1);
                double gap = (double)widest / height;
                var (left, right) = (letter(i - 1), letter(i));
                // Digits and lone consonants are narrow: they stand further apart without a space.
                bool pair = left is [>= '0' and <= '9'] && right is [>= '0' and <= '9'] || IsLone(left) && IsLone(right);
                bool space = gap >= (pair ? PairSpace : Space);
                if (otherWay && gap is >= MaybeFrom and < MaybeTo) space = !space;
                if (space) name.Append(' ');
                name.Append(right);
            }
            return name.ToString();
        }
        string AsRead(IReadOnlyList<Letter> run, bool otherWay = false) => Spaced(run, i => run[i].Text, otherWay);
        string With(IReadOnlyList<Letter> run, int at, string letter, bool otherWay = false) => Spaced(run, i => i == at ? letter : run[i].Text, otherWay);

        // Ink far from every letter was left out, e.g. a lone consonant before the name.
        int leftOut = Enumerable.Range(0, ink.Length).Count(x => ink[x] && best.All(l => Math.Abs(l.X - x) > 0.75 * height));
        bool hidden = leftOut > 0.2 * height || texts.Any(text => OddEnd.IsMatch(text));

        var name = Join(best.Select(l => l.Text));
        var lone = Lone.GetValueOrDefault(best[0].Text, "");
        bool likelyLone = lone.Length > 0 && name.Length >= 3 && Surnames.Contains(name[1]) && IsSyllable(name[2]);
        bool sure = texts.Distinct().Count() == 1 && runs.All(run => run.All(l => l.P >= SureP)) && !likelyLone && !hidden;

        var candidates = new List<string>();
        void Add(string candidate) { if (!candidates.Contains(candidate)) candidates.Add(candidate); }
        if (likelyLone) foreach (var c in lone) Add(With(best, 0, c.ToString()));
        foreach (var run in order) Add(AsRead(run));
        foreach (var run in order) Add(likelyLone && ReferenceEquals(run, best) ? With(run, 0, lone[..1], otherWay: true) : AsRead(run, otherWay: true));
        if (!sure)
        {
            foreach (var run in order)
                for (int i = 0; i < run.Count; i++)
                    if (run[i].P < DoubtfulP) foreach (var other in run[i].Others) Add(With(run, i, other));
            foreach (var run in order)
                foreach (var c in Lone.GetValueOrDefault(run[0].Text, "")) Add(With(run, 0, c.ToString()));
        }
        return new NameGuess(candidates[0], sure, hidden, candidates.Take(MaxCandidates).ToList());
    }
}
