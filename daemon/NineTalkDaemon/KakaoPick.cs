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
    public static Seen? Choose(IReadOnlyList<Seen> windows, string name, int elapsedMs)
    {
        foreach (var w in windows)
            if (w.IsNew && w.HasInput && KakaoNames.Same(w.Title, name)) return w;
        if (elapsedMs < SettleMs) return null;
        foreach (var w in windows)
            if (w.IsNew && KakaoNames.Same(w.Title, name)) return w;
        bool last = elapsedMs >= GiveUpMs;
        foreach (var w in windows)
            if (w.IsNew && w.HasInput) return last ? w : null;
        // Something else opened, or another chat was brought forward: that was KakaoTalk's answer, not this one.
        if (windows.Any(w => w.IsNew || (w.InFront && !w.WasInFront && !KakaoNames.Same(w.Title, name)))) return null;
        var open = windows.Where(w => !w.IsNew && w.HasInput && KakaoNames.Same(w.Title, name)).ToList();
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
