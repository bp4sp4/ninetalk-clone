using System.Text.RegularExpressions;

namespace NineTalkDaemon;

/// <summary>
/// One row of the new KakaoTalk's friend list as UI Automation reports it. Kind: the QML class, e.g.
/// ContactFriendDelegate or ContactSectionHeaderDelegate. Top is measured from the top of the list.
/// </summary>
readonly record struct QtRow(string Kind, string Text, int Top, int Height)
{
    public int Bottom => Top + Height;
    public bool IsHeader => Kind.StartsWith("ContactSectionHeader", StringComparison.Ordinal);
    public bool IsMe => Kind.StartsWith("ContactMe", StringComparison.Ordinal);
    /// <summary>A friend, not a heading, the user's own profile or a chat (search results list those too).</summary>
    public bool IsFriend => Kind.StartsWith("Contact", StringComparison.Ordinal) && !IsHeader && !IsMe;
}

/// <summary>Compares two looks at a scrolling list. No Windows calls, so it can be tested anywhere.</summary>
static class QtRows
{
    /// <summary>Rows this close are in the same place: a look can be taken while the list still glides.</summary>
    public const int Near = 3;

    /// <summary>
    /// How far the rows moved between two looks (negative: scrolled down), or null when the looks share no row.
    /// The distance on which the most different rows agree wins, so friends with the same name do not mislead it.
    /// When several distances are equally likely (a screen full of one name), the one nearest to <paramref name="hint"/>.
    /// </summary>
    public static int? Shift(IReadOnlyList<QtRow> before, IReadOnlyList<QtRow> after, int hint)
    {
        static bool Same(QtRow a, QtRow b) => a.Kind == b.Kind && a.Text == b.Text;
        if (before.Count == 0 || after.Count == 0) return null;
        (int Delta, int Labels)? best = null;
        foreach (var delta in before.SelectMany(b => after.Where(a => Same(a, b)).Select(a => a.Top - b.Top)).Distinct())
        {
            var matched = before.Where(b => after.Any(a => Same(a, b) && Math.Abs(a.Top - b.Top - delta) <= Near)).ToList();
            // Rows that should be on both looks at this distance: most of them must be there.
            int shared = before.Count(b => b.Top + delta >= after[0].Top - Near && b.Bottom + delta <= after[^1].Bottom + Near);
            if (matched.Count * 2 < shared) continue;
            int labels = matched.Select(m => (m.Kind, m.Text)).Distinct().Count();
            if (best is null || labels > best.Value.Labels
                || labels == best.Value.Labels && Math.Abs(delta - hint) < Math.Abs(best.Value.Delta - hint))
                best = (delta, labels);
        }
        return best?.Delta;
    }

    /// <summary>
    /// How many people the matching rows stand for (all rows, top first). A favourite is listed twice, among the
    /// favourites and among all friends: exactly two equal rows, the first under the
    /// favourites heading and the second under a later one, are one person. Anything
    /// else counts as several, so that nothing is sent when it is not clear to whom.
    /// </summary>
    public static int People(IReadOnlyList<QtRow> rows, Func<QtRow, bool> isMatch)
    {
        var at = Enumerable.Range(0, rows.Count).Where(i => isMatch(rows[i])).ToList();
        if (at.Count != 2) return at.Count;
        var heading = rows.Take(at[0]).LastOrDefault(row => row.IsHeader).Text?.Trim() ?? "";
        bool favourite = (heading.StartsWith("즐겨찾기", StringComparison.Ordinal) || heading.StartsWith("Favorite", StringComparison.OrdinalIgnoreCase))
            && rows[at[0]].Kind == rows[at[1]].Kind && rows[at[0]].Text == rows[at[1]].Text
            && rows.Skip(at[0] + 1).Take(at[1] - at[0] - 1).Any(row => row.IsHeader);
        return favourite ? 1 : at.Count;
    }

    /// <summary>False when a look has a hole between two rows: KakaoTalk was still building them.</summary>
    public static bool Whole(IReadOnlyList<QtRow> rows, int gap)
    {
        int bottom = rows.Count > 0 ? rows[0].Top : 0;
        foreach (var row in rows)
        {
            if (row.Top - bottom > gap) return false;
            bottom = Math.Max(bottom, row.Bottom);
        }
        return rows.Count > 0;
    }
}

/// <summary>Collects the friends from look after look at the list, each row once. No Windows calls.</summary>
sealed class QtFriendWalk(Action<FriendName> onName, Action<string> log, int gap)
{
    // "친구 433", "친구, 433"; not "생일인 친구" or "친구의 생일".
    static readonly Regex FriendsHeader = new(@"^(친구|Friends)(?=$|[\s,\d(])[^\d]*(?<count>\d[\d,]*)?", RegexOptions.Compiled);

    int doneTop, doneHeight;
    bool inFriends;

    public int Total { get; private set; }
    public int Unreadable { get; private set; }
    public int Holes { get; private set; }
    /// <summary>The number in the "친구 N" heading.</summary>
    public int? Expected { get; private set; }
    public bool SeenFriends { get; private set; }
    /// <summary>Another heading followed the friends: nothing more to read.</summary>
    public bool Past { get; private set; }
    /// <summary>The heading says there are more friends than were read so far.</summary>
    public bool Missing => Expected is int n && Total + Unreadable < n;

    public ReadSummary Summary => new(Total, Expected, Unreadable, 0);

    public void Start(IReadOnlyList<QtRow> rows)
    {
        foreach (var row in rows) Take(row);
        if (rows.Count > 0) (doneTop, doneHeight) = (rows[^1].Top, rows[^1].Height);
    }

    /// <summary>The next look, whose rows are <paramref name="shift"/> away from where the last look had them.</summary>
    public void Advance(IReadOnlyList<QtRow> rows, int shift)
    {
        doneTop += shift;
        var fresh = rows.Where(row => row.Top > doneTop + doneHeight / 2).ToList();
        if (fresh.Count == 0) return;
        if (fresh[0].Top - (doneTop + doneHeight) > gap)
        {
            Holes++;
            log($"  목록 사이가 {fresh[0].Top - (doneTop + doneHeight)}px 비어 있음 ({Total}명째 다음)");
        }
        foreach (var row in fresh) Take(row);
        (doneTop, doneHeight) = (fresh[^1].Top, fresh[^1].Height);
    }

    void Take(QtRow row)
    {
        if (row.IsHeader)
        {
            var match = FriendsHeader.Match(row.Text.Trim());
            log($"  제목 '{row.Text}'");
            if (match.Success && !SeenFriends)
            {
                (inFriends, SeenFriends) = (true, true);
                if (int.TryParse(match.Groups["count"].Value.Replace(",", ""), out var n)) Expected = n;
            }
            else
            {
                if (inFriends) Past = true;
                inFriends = false;
            }
            return;
        }
        if (!inFriends || row.IsMe) return;
        var name = NameOf(row.Text);
        if (name.Length == 0) { Unreadable++; return; }
        Total++;
        onName(new FriendName(name, false));
    }

    /// <summary>
    /// A row reads "이름, 상태메시지", or just the name. A name that itself holds ", " is cut there: the two
    /// cannot be told apart.
    /// </summary>
    public static string NameOf(string row)
    {
        int end = row.IndexOf(", ", StringComparison.Ordinal);
        return (end < 0 ? row : row[..end]).Trim();
    }
}
