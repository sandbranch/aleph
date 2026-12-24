import Foundation

// What VoiceOver says for what a page draws (backlog #1805). A row is one
// element: its label is its text as a person reads it, then what its bullet
// shows it is, its tags as words, its task count, the values its search shows
// and its note; its value is a task's state and whether its rows show. The
// words are worked out here, apart from the views, so the tests can read them.

enum Spoken {
    /// A row's text as it reads: the text the row draws, a formula's value in
    /// place of its formula and a file by its name, a Calendar node by the name
    /// the Mac gives it, a tag's own row by its name. The icons and the tags'
    /// chips are left out: the chips are said as words (`tags`).
    static func text(of node: SnapshotNode, isTag: Bool = false, calendarName: String? = nil) -> String {
        if node.kind == "code" { return node.runs?.first?.s ?? node.title }
        if node.kind == "formula", let formula = node.formula {
            return FormulaRest.parts(formula).filter { !$0.isEmpty }.joined(separator: ", ")
        }
        var plain = node
        plain.icon = nil
        return RowText.pieces(of: plain, tags: [:], isTag: isTag, showTags: false, calendarName: calendarName)
            .reduce(into: "") { out, piece in
                if case .text(let a) = piece { out += String(a.characters) }
            }
    }

    /// The row's tags as words, as its chips show them: "tagged errand",
    /// "tagged errand and home". Nil with none.
    static func tags(_ names: [String]?) -> String? {
        guard let names, !names.isEmpty else { return nil }
        return "tagged " + list(names.map { $0.replacingOccurrences(of: "_", with: " ") })
    }

    /// Words joined as the voice guide lists them: "a", "a and b", "a, b and c".
    static func list(_ items: [String]) -> String {
        guard let last = items.last else { return "" }
        return items.count == 1 ? last : items.dropLast().joined(separator: ", ") + " and " + last
    }

    /// The count after a row's text, "2/5", in words: "2 of 5 tasks done".
    static func count(_ c: TaskCount) -> String {
        "\(c.done) of \(c.total) \(c.total == 1 ? "task" : "tasks") done"
    }

    /// What the bullet's glyph shows the row is, said once, after its text. A
    /// plain row, a formula list's value and a capture the Mac hasn't filed say nothing.
    static func kind(_ glyph: Bullet.Glyph) -> String? {
        switch glyph {
        case .search: "search node"
        case .formula: "formula"
        case .tag: "tag"
        case .field: "property"
        case .diamond: "clone"
        // The node is one of the rows this row stands under, so the outline stops here.
        case .cycle: "appears above"
        case .dot, .value, .pending: nil
        }
    }

    /// A row's label: its text, then those of its kind, tags, task count, the
    /// values its search shows and its note that it has, a comma between each.
    static func label(
        text: String, kind: String? = nil, tags: [String]? = nil, count: TaskCount? = nil,
        details: String? = nil, note: String? = nil
    ) -> String {
        [text, kind, Self.tags(tags), count.map(Self.count), details, note]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: ", ")
    }

    /// A row's value: a task's state, then, for a row with rows under it,
    /// whether they show. Empty for a row with neither.
    static func value(task: String?, open: Bool?) -> String {
        [task.map { $0 == "done" ? "Done" : "Not done" }, open.map { $0 ? "Expanded" : "Collapsed" }]
            .compactMap { $0 }
            .joined(separator: ", ")
    }

    /// A relations fold's label: its title and how many rows it holds, "Mentioned in, 3". Its state is the fold's
    /// value (`value(task:open:)`), "Expanded" or "Collapsed".
    static func fold(title: String, count: Int) -> String {
        "\(title), \(count)"
    }

    /// A link in a row's text, as an action VoiceOver offers on the row.
    struct Link: Hashable {
        let name: String
        let url: URL
    }

    /// The links in a row's text, each target once, in the text's order: a
    /// node's link opens its page, a web link its address.
    /// With `tags`, each of the node's tags the snapshot names follows, as the chip that opens it does (backlog #1891).
    static func links(of node: SnapshotNode, tags: [String: Tag] = [:]) -> [Link] {
        var seen = Set<URL>()
        let inText: [Link] = (node.runs ?? []).compactMap { run in
            let url: URL? = switch run.kind {
            case .link(let id): RowText.url(of: id)
            case .web(let href): URL(string: href)
            default: nil
            }
            guard let url, seen.insert(url).inserted else { return nil }
            return Link(name: "Open \(run.s)", url: url)
        }
        let chips: [Link] = (node.tags ?? []).compactMap { name in
            guard let id = tags[name]?.id else { return nil }
            let url = RowText.url(of: id)
            guard seen.insert(url).inserted else { return nil }
            return Link(name: "Open tag \(name.replacingOccurrences(of: "_", with: " "))", url: url)
        }
        return inText + chips
    }

    /// A file under a row by its name: the name the row's text gives it, or its file's name, its
    /// extension left out, since the word or the trait after it says what the file is. The snapshot
    /// carries no other description of a picture.
    static func fileName(_ label: String, path: String) -> String {
        let given = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = given.isEmpty ? String(path.split(separator: "/").last ?? Substring(path)) : given
        guard let ext = Figure.fileExtension(of: name) else { return name }
        return String(name.dropLast(ext.count + 1))
    }

    /// A figure under a row: a picture by its name, its trait saying it is an image; a video by its
    /// name, the word and its length; a PDF's first page by its name and the word.
    static func figure(_ kind: Figure.Kind, name: String, length: String? = nil) -> String {
        switch kind {
        case .video: [name, "video", length].compactMap { $0 }.joined(separator: ", ")
        case .pdf: "\(name), PDF"
        case .picture, .page: name
        }
    }

    /// A web link's card: the page's title and its site, or the site alone for a page behind a sign-in.
    static func card(href: String, page: LinkPreview) -> String {
        [page.title, LinkCards.site(of: href, page: page)].compactMap { $0 }.joined(separator: ", ")
    }

    /// A kept page's card: its title, the site it was kept from when the copy names it, and what it opens.
    static func keptPage(title: String, site: String?) -> String {
        [title, site, "local copy"].compactMap { $0 }.joined(separator: ", ")
    }
}
