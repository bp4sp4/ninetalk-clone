using System.Text.RegularExpressions;

namespace NineTalkDaemon;

/// <summary>MultipleKakao: two or more accounts are open (one may be locked), and no way to tell which is meant.</summary>
public enum KakaoState { NotRunning, LoggedOut, Locked, Ready, MultipleKakao }

/// <summary>
/// Window class names and titles of a KakaoTalk that runs inside Sandboxie (a common way to keep a second
/// account open). Sandboxie renames both, so such a KakaoTalk was not recognised at all:
/// - class "EVA_Window_Dblclk" becomes "Sandbox:DefaultBox::EVA_Window_Dblclk" (its docs, OpenWinClass);
/// - title "홍길동" becomes "[#] 홍길동 [#]", or "[#] [DefaultBox] 홍길동 [#]" with BoxNameTitle=y.
/// Text only, no Windows calls, so it can be tested anywhere.
/// </summary>
static class KakaoNames
{
    // One or two colons before the class: the docs show two, some versions write one.
    static readonly Regex Renamed = new(@"^Sandbox:(?<box>[^:]+)::?(?<name>[^:].*)$", RegexOptions.Compiled);

    const string MarkStart = "[#] ", MarkEnd = " [#]";

    /// <summary>Whether a chat's title is this friend's name, spaces aside.</summary>
    public static bool Same(string title, string name) =>
        string.Concat(title.Where(c => !char.IsWhiteSpace(c))) == string.Concat(name.Where(c => !char.IsWhiteSpace(c)));

    /// <summary>Whether a friend's name holds a text that was searched for, spaces aside. Names from a Mac or iPhone can come with their letters taken apart.</summary>
    public static bool Holds(string name, string text)
    {
        static string Plain(string value)
        {
            try { value = value.Normalize(); }
            catch (ArgumentException) { } // half an emoji
            return string.Concat(value.Where(c => !char.IsWhiteSpace(c) && char.GetUnicodeCategory(c) != System.Globalization.UnicodeCategory.Format));
        }
        return Plain(name).Contains(Plain(text), StringComparison.Ordinal);
    }

    /// <summary>
    /// Where a chat title and a name part, for the log without either of them: how many letters agree (spaces
    /// aside) and what kind of letter comes next on each side. Symbols get their code (an ellipsis, a full-width
    /// bracket, an invisible mark), letters only their kind.
    /// </summary>
    public static string Difference(string title, string name)
    {
        string a = string.Concat(title.Where(c => !char.IsWhiteSpace(c))), b = string.Concat(name.Where(c => !char.IsWhiteSpace(c)));
        int same = 0;
        while (same < a.Length && same < b.Length && a[same] == b[same]) same++;
        static string Kind(string text, int at)
        {
            if (at >= text.Length) return "끝";
            char c = text[at];
            if (c >= '가' && c <= '힣') return "한글";
            if (c >= '0' && c <= '9') return "숫자";
            if (c < 128 && char.IsLetter(c)) return "영문";
            // Full-width letters and digits (Ａ, １) look like the plain ones: their code tells them apart.
            if (char.IsLetter(c) && (c < '\uFF00' || c > '\uFFEF')) return "다른 글자";
            return $"기호 U+{(int)c:X4}";
        }
        return $"공백 빼고 앞 {same}자 같음, 다음: 제목 {Kind(a, same)} / 이름 {Kind(b, same)}";
    }

    /// <summary>What comes before a name: "등사복)", "[사복] ", and without a bracket only words that are nobody's name ("당근 홍길동 5678"). The same words as TAGS in web/lib/payers.ts.</summary>
    static readonly Regex Label = new(@"^(?:(?:(?:당근마켓|당근|맘카페|네이버|인스타그램|인스타|페이스북|페북|카카오|구글|토스|틱톡|캐시워크|캐시슬라이드|바로취업|블로그|유튜브|등사복|등보육|고졸|대졸)(?:[\s/_.,·|-]+|(?=(?!마켓|그램|뱅크|페이|스토리|쇼핑)[가-힣]{2,4}[^\p{L}0-9]*[0-9]{4})))+(?=[\p{L}(\[（【]))?(?:[^)\]）】\s0-9]*[)\]）】]\s*)?", RegexOptions.Compiled);
    static readonly Regex Relative = new(@"^\s*(어머니|아버지|어머|아버|부모|엄마|아빠|남편|아내|보호자|학부모|이모|삼촌|언니|오빠|누나|형|동생|딸|아들|친구|소개|지인)", RegexOptions.Compiled);

    /// <summary>Said anywhere else, it is somebody of the family: "홍길동(어머니)", "홍길동 1234 와이프", "[엄마]홍길동".</summary>
    static readonly Regex Family = new(@"어머니|어머님|아버지|아버님|엄마|아빠|부모|남편|와이프|배우자|보호자|할머니|할아버지|모친|부친|동생|삼촌|언니|오빠|누나|아들|시누이|(?<!\p{L})(아내|신랑|신부|이모|고모|며느리|사위|장모|장인|처남|처제|형부|형수|매형|조카|가족|자녀|친?형님?(?!\p{L}))|딸님?(?!\p{L})", RegexOptions.Compiled);
    /// <summary>Names in a row are a group chat: "홍길동, 김철수".</summary>
    static readonly Regex MoreNames = new(@"^\s*[,，&]\s*\p{L}", RegexOptions.Compiled);

    /// <summary>
    /// Whether a friend is called this: "등사복)홍길동 1234 고졸" is 홍길동; "홍길동 어머니" and "김철수 5555 (소개)홍길동" are not.
    /// The same rule as isCalled in web/lib/payers.ts, which shows the friends a student may be.
    /// </summary>
    public static bool Called(string title, string name)
    {
        string text, wanted;
        try { (text, wanted) = (title.Normalize().ToLowerInvariant().Trim(), name.Normalize().ToLowerInvariant().Trim()); }
        catch (ArgumentException) { return false; } // half an emoji
        if (wanted.Length == 0) return false;
        int label = Label.Match(text).Length;
        for (int at = text.IndexOf(wanted, StringComparison.Ordinal); at >= 0; at = text.IndexOf(wanted, at + 1, StringComparison.Ordinal))
        {
            var (before, after) = (text[..at], text[(at + wanted.Length)..]);
            if (at != label && before.Length > 0 && char.IsLetter(before[^1]) || after.Length > 0 && char.IsLetter(after[0]) || Relative.IsMatch(after)) continue;
            if (Family.IsMatch(before) || Family.IsMatch(after) || MoreNames.IsMatch(after)) continue;
            if (!before.Any(char.IsLetter) || at == label) return true;
        }
        return false;
    }

    /// <param name="byName">The name is the student's own, not the friend's name in KakaoTalk.</param>
    public static bool Fits(string title, string name, bool byName) => byName ? Called(title, name) : Same(title, name);

    /// <summary>The class name the program itself chose, without Sandboxie's prefix.</summary>
    public static string BaseClass(string className) =>
        Renamed.Match(className) is { Success: true } match ? match.Groups["name"].Value : className;

    /// <summary>The sandbox the window belongs to, or null when its class was not renamed.</summary>
    public static string? BoxName(string className) =>
        Renamed.Match(className) is { Success: true } match ? match.Groups["box"].Value : null;

    /// <summary>Whether a title carries Sandboxie's marks (also there when the class names are left alone).</summary>
    public static bool HasSandboxMarks(string title) =>
        title.Length >= MarkStart.Length + MarkEnd.Length && title.StartsWith(MarkStart, StringComparison.Ordinal) && title.EndsWith(MarkEnd, StringComparison.Ordinal);

    static string WithoutMarks(string title) => title[MarkStart.Length..^MarkEnd.Length];

    /// <summary>
    /// The sandbox name Sandboxie writes into titles ("[#] [DefaultBox] 카카오톡 [#]", BoxNameTitle=y), read off
    /// KakaoTalk's main window, whose own title never starts with a bracket. Null when it writes none: then a
    /// bracket in a chat's title belongs to the friend's name.
    /// </summary>
    public static string? TitleBox(string mainTitle)
    {
        if (!HasSandboxMarks(mainTitle)) return null;
        var bare = WithoutMarks(mainTitle);
        int end = bare.IndexOf("] ", StringComparison.Ordinal);
        return bare.StartsWith('[') && end > 1 ? bare[1..end] : null;
    }

    /// <summary>
    /// The title without Sandboxie's marks. Only for windows of a sandboxed KakaoTalk: a friend may really have
    /// such a name. <paramref name="titleBox"/> is what <see cref="TitleBox"/> found on the main window.
    /// </summary>
    public static string BareTitle(string title, string? titleBox)
    {
        if (!HasSandboxMarks(title)) return title;
        var bare = WithoutMarks(title);
        var box = $"[{titleBox}] ";
        return titleBox is not null && bare.StartsWith(box, StringComparison.Ordinal) ? bare[box.Length..] : bare;
    }
}

/// <summary>Chooses the chat window that opened for a friend among KakaoTalk's windows. No Windows calls.</summary>
static class ChatPick
{
    /// <param name="HasInput">Whether the window holds a message box, i.e. is a chat room.</param>
    /// <param name="IsNew">Whether it appeared after we asked KakaoTalk to open the chat.</param>
    /// <param name="InFront">Whether it is KakaoTalk's active window, or in front of its other windows.</param>
    /// <param name="WasInFront">The same, before we asked.</param>
    public readonly record struct Seen(IntPtr Window, string Title, bool HasInput, bool IsNew, bool InFront, bool WasInFront);

    /// <summary>From here on a chat that was open before is accepted, if KakaoTalk visibly brought it forward.</summary>
    public const int SettleMs = 3000;
    /// <summary>The last look, after every way of opening the chat was tried.</summary>
    public const int GiveUpMs = 10_000;

    /// <summary>
    /// The title alone does not prove a chat that was open before is the friend's: a group chat, or someone who is
    /// not a friend, can have the same name, and on a slow PC the friend's own chat may still be on its way.
    /// 1. A new window titled with the name: at once when it is a chat, after <see cref="SettleMs"/> when it has
    ///    no message box yet.
    /// 2. A new chat with another title: only at the end (it can be the previous friend's, opened late, or one
    ///    the user opened). The caller types nothing and reports room_mismatch. While there is one, no chat that
    ///    was open before is taken: the friend's chat is probably that one, under another title.
    /// 3. The one chat with that title that was open before: from <see cref="SettleMs"/> when it came to the front
    ///    after we asked, at the end when it is in front. Never when two have that title, when it stayed behind,
    ///    or while any other window is new or was brought forward instead.
    /// </summary>
    public static Seen? Choose(IReadOnlyList<Seen> windows, string name, int elapsedMs, bool byName = false)
    {
        foreach (var w in windows)
            if (w.IsNew && w.HasInput && KakaoNames.Fits(w.Title, name, byName)) return w;
        if (elapsedMs < SettleMs) return null;
        foreach (var w in windows)
            if (w.IsNew && KakaoNames.Fits(w.Title, name, byName)) return w;
        bool last = elapsedMs >= GiveUpMs;
        foreach (var w in windows)
            if (w.IsNew && w.HasInput) return last ? w : null;
        // Something else opened, or another chat was brought forward: that was KakaoTalk's answer, not this one.
        if (windows.Any(w => w.IsNew || (w.InFront && !w.WasInFront && !KakaoNames.Fits(w.Title, name, byName)))) return null;
        var open = windows.Where(w => !w.IsNew && w.HasInput && KakaoNames.Fits(w.Title, name, byName)).ToList();
        // One that was in front all along shows nothing but its title: then the spaces must agree, too.
        return open.Count == 1 && open[0].InFront && (!open[0].WasInFront || last && open[0].Title == name) ? open[0] : null;
    }
}

/// <summary>Compares what the message box holds with the text put into it. No Windows calls.</summary>
static class InputText
{
    /// <summary>Other: nothing of our text is there, only someone else's. Different: cannot be told.</summary>
    public enum Held { Ours, OursAndMore, Other, Different }

    /// <summary>Line breaks read back differently from how they were put in; spaces at the ends do not matter.</summary>
    static string Plain(string text) => Regex.Replace(text, "\r\n|[\r\n\v\u2028\u2029]", "\n").Trim();

    public static Held Compare(string box, string ours)
    {
        var (held, text) = (Plain(box), Plain(ours));
        if (held == text) return Held.Ours;
        if (text.Length > 0 && held.Contains(text, StringComparison.Ordinal)) return Held.OursAndMore;
        // U+FFFC stands for a picture: KakaoTalk may have replaced part of our text.
        var (heldLetters, letters) = (Letters(held), Letters(text));
        if (heldLetters.Length == 0 || letters.Length == 0 || held.Contains('\uFFFC')) return Held.Different;
        int part = Math.Min(10, letters.Length);
        // A piece of our text (read back cut short) is not someone else's.
        return letters.Contains(heldLetters, StringComparison.Ordinal) || heldLetters.Contains(letters[..part], StringComparison.Ordinal) || heldLetters.Contains(letters[^part..], StringComparison.Ordinal)
            ? Held.Different : Held.Other;
    }

    /// <summary>Whether the box holds nothing but letters of our text in their order: all, some or none of it arrived.</summary>
    public static bool OnlyOurs(string box, string ours)
    {
        var text = Plain(ours);
        int at = 0;
        foreach (char c in Plain(box))
        {
            at = text.IndexOf(c, at) + 1;
            if (at == 0) return false;
        }
        return true;
    }

    /// <summary>Filtered first: Normalize throws on half an emoji (a text cut short).</summary>
    static string Letters(string text) => string.Concat(text.Where(char.IsLetterOrDigit)).Normalize().ToLowerInvariant();
}

/// <summary>Decides which KakaoTalk is used when several are running. No Windows calls.</summary>
static class AccountPick
{
    /// <summary>One KakaoTalk main window: its process, whether it runs in a sandbox, and its login state.</summary>
    public readonly record struct Account(uint ProcessId, bool Sandboxed, KakaoState State);

    /// <summary>
    /// A KakaoTalk outside a sandbox always goes first, also when it is locked or logged out: otherwise messages
    /// would quietly go out from the other account. A sandboxed one is used only when it is the only kind there.
    /// Among those, the logged-in one. Two accounts are MultipleKakao, because picking one could send from the
    /// wrong one. A locked one counts as an account: KakaoTalk locks itself when left alone, and the other one
    /// must not take over just because of that.
    /// </summary>
    /// <param name="accounts">The main windows found (a login screen has none).</param>
    /// <param name="plainRunning">A KakaoTalk outside a sandbox is running, with or without a main window.</param>
    /// <param name="sandboxedRunning">The same for one in a sandbox.</param>
    /// <returns>The state, and the index of the window to use (-1 when there is none to use).</returns>
    public static (KakaoState state, int index) Choose(IReadOnlyList<Account> accounts, bool plainRunning, bool sandboxedRunning)
    {
        bool plain = plainRunning || accounts.Any(a => !a.Sandboxed);
        var usable = Enumerable.Range(0, accounts.Count).Where(i => accounts[i].Sandboxed != plain).ToList();
        if (usable.Count == 0) return (plain || sandboxedRunning ? KakaoState.LoggedOut : KakaoState.NotRunning, -1);
        var ready = usable.Where(i => accounts[i].State == KakaoState.Ready).ToList();
        var signedIn = usable.Where(i => accounts[i].State is KakaoState.Ready or KakaoState.Locked).Select(i => accounts[i].ProcessId);
        if (ready.Count > 0 && signedIn.Distinct().Count() > 1) return (KakaoState.MultipleKakao, -1);
        if (ready.Count > 0) return (KakaoState.Ready, ready[0]);
        foreach (var i in usable)
            if (accounts[i].State == KakaoState.Locked) return (KakaoState.Locked, i);
        return (KakaoState.LoggedOut, usable[0]);
    }
}
