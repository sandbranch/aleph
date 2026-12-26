import SwiftUI

/// A list's view as the Mac shows its rows (backlog #1778 for a search's
/// results, #1803 for a plain list's rows, docs/plans/views.md): the heading
/// where a group starts, the values of the fields the view shows at the end of
/// each row's line (`RowDetails` on the Mac), each result's path above it when
/// a search shows paths, and the view chip under the list, which names the view
/// in the Mac's words (`ViewChip`). The Mac has already sorted, grouped and
/// filtered the rows, so the phone draws only what the view adds.
enum ListInView {
    /// The fields each row shows, in order: the view's own list, or the
    /// sort's field when it sorts by one and names none (`shownFieldIds`).
    static func shownFields(_ view: SnapshotView?) -> [String] {
        if let show = view?.show { return show }
        if let sort = view?.sort, sort.by == "field", let field = sort.field { return [field] }
        return []
    }

    /// The view chip's words, `Created ↓ · Paths · Shows Stage`, and the
    /// sentences its tooltip holds on the Mac, which VoiceOver reads.
    struct Chip: Equatable {
        let words: String
        let said: String
    }

    /// What the chip under a list says, in the Mac's order: its layout, its
    /// sort, its group, done tasks hidden, a plain list's filter, paths, and the
    /// fields it shows. Nil when it names nothing. The Mac's Library also says
    /// Orphans while a window lists its orphans alone: that choice lives in the
    /// window and is never saved, so the phone, which lists the Library whole,
    /// never says it.
    static func chip(of id: String, in s: GraphSnapshot) -> Chip? {
        guard let node = s.nodes[id] else { return nil }
        let view = node.view
        var parts: [String] = []
        var said: [String] = []
        if let layout = node.layout.flatMap({ layoutWords[$0] }) {
            parts.append(layout.part)
            said.append(layout.sentence)
        }
        if let sort = view?.sort, let words = sortWords(sort, in: s) {
            parts.append(words.part)
            said.append(words.sentence)
        }
        if let group = view?.group {
            let name = fieldName(group, in: s)
            parts.append("By \(name)")
            said.append("Grouped by \(name).")
        }
        if view?.hideDone == true {
            parts.append("Done hidden")
            said.append("Done tasks are hidden.")
        }
        // Where rows show one: the outline and a document, but not a search's results read as one (backlog #145).
        if view?.numbered == true, NumberRule.of(
            kind: node.kind, layout: node.layout, numbered: true, document: NumberRule.document(kind: node.kind, layout: node.layout, inherited: nil)
        ) != nil {
            parts.append("Numbered")
            said.append("Each node shows its number.")
        }
        if node.kind != "search", let filter = node.filter {
            parts.append("Filtered: \(count(filter.matched)) of \(count(filter.total))")
            said.append(id == s.roots.library ? libraryFilterSentence(filter) : filterSentence(filter))
        }
        if view?.paths == true {
            parts.append("Paths")
            said.append("Each result shows its path above it.")
        }
        if let show = view?.show, !show.isEmpty {
            let names = show.map { fieldName($0, in: s) }
            parts.append("Shows \(names.joined(separator: ", "))")
            said.append("Each node shows \(listed(names)) at the end of its line.")
        }
        guard !parts.isEmpty else { return nil }
        return Chip(words: parts.joined(separator: " · "), said: said.joined(separator: " "))
    }

    /// What the chip says of each layout but the outline, and its sentence, as the Mac's `LAYOUT_SAID`.
    private static let layoutWords: [String: (part: String, sentence: String)] = [
        "document": ("Document", "The rows read as a document: headings and paragraphs."),
        "tabs": ("Tabs", "Each child shows as a tab, with one tab open below the strip."),
        "cards": ("Cards", "Each child shows as a card in a grid."),
    ]

    /// A count as the Mac's chip writes it, its thousands grouped by commas: `1,234`.
    private static func count(_ n: Int) -> String {
        n.formatted(.number.locale(Locale(identifier: "en")))
    }

    /// What a list's filter keeps, in a sentence, as the Mac's `filterSentence`.
    private static func filterSentence(_ f: SnapshotFilter) -> String {
        if f.total == 1 { return f.matched == 1 ? "The node under it matches the filter." : "The node under it doesn’t match the filter." }
        let of = "of the \(count(f.total)) nodes under it"
        if f.matched == 0 { return "None \(of) match the filter." }
        return f.matched == 1 ? "1 \(of) matches the filter, shown under its parents." : "\(count(f.matched)) \(of) match the filter, each shown under its parents."
    }

    /// What the Library's filter keeps of its own nodes, in a sentence, as the Mac's `libraryFilterSentence`.
    private static func libraryFilterSentence(_ f: SnapshotFilter) -> String {
        if f.total == 0 { return "The Library holds no nodes." }
        if f.total == 1 { return f.matched == 1 ? "The Library’s one node matches the filter." : "The Library’s one node doesn’t match the filter." }
        let of = "of the Library’s \(count(f.total)) nodes"
        if f.matched == 0 { return "None \(of) match the filter." }
        return f.matched == 1 ? "1 \(of) matches the filter." : "\(count(f.matched)) \(of) match the filter."
    }

    /// The sort's part of the chip, `Created ↓`, and its sentence; nil for a key this phone doesn't know.
    private static func sortWords(_ sort: SnapshotView.Sort, in s: GraphSnapshot) -> (part: String, sentence: String)? {
        let desc = sort.desc == true
        let arrow = desc ? "↓" : "↑"
        switch sort.by {
        case "text":
            return ("Text \(arrow)", desc ? "Sorted by text, Z to A." : "Sorted by text, A to Z.")
        case "created":
            return ("Created \(arrow)", desc ? "Sorted by date created, newest first." : "Sorted by date created, oldest first.")
        case "edited":
            return ("Edited \(arrow)", desc ? "Sorted by date edited, newest first." : "Sorted by date edited, oldest first.")
        case "field":
            let name = fieldName(sort.field, in: s)
            return ("\(name) \(arrow)", desc ? "Sorted by \(name), high to low." : "Sorted by \(name), low to high.")
        default:
            return nil
        }
    }

    /// A field as the chip names it: its name, or "a property" while it has none, as the Mac's.
    private static func fieldName(_ id: String?, in s: GraphSnapshot) -> String {
        let name = id.flatMap { s.fields[$0]?.name }?.trimmingCharacters(in: .whitespaces) ?? ""
        return name.isEmpty ? "a property" : name
    }

    /// Names in a sentence: `Stage`, `Stage and Due`, `Stage, Due and Owner`.
    private static func listed(_ names: [String]) -> String {
        guard names.count > 1, let last = names.last else { return names.joined() }
        return "\(names.dropLast().joined(separator: ", ")) and \(last)"
    }

    /// Whether a row of `list` shows its path above it: a search's result, when the
    /// search shows paths. The Mac draws no path on a plain list's rows.
    static func showsPath(_ list: String?, in s: GraphSnapshot?) -> Bool {
        guard let list, let node = s?.nodes[list] else { return false }
        return node.kind == "search" && node.view?.paths == true
    }

    /// A row's values in the fields its list shows, as the Mac's `RowDetails`
    /// reads them: a field's values joined by commas, the fields by middle dots,
    /// a field it holds no value in left out. Nil when it holds none.
    static func details(of node: SnapshotNode, fields: [String], in s: GraphSnapshot) -> String? {
        let parts = fields.compactMap { field -> String? in
            guard s.fields[field] != nil else { return nil }
            let values = (node.fields ?? []).filter { $0.field == field }.flatMap(\.values)
                .map { text(of: $0, field: field, in: s) }
                .filter { !$0.isEmpty }
            return values.isEmpty ? nil : values.joined(separator: ", ")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// A value as the line shows it: a node as the phone's field table draws it
    /// (`FieldsView.shown`: a Date value by its field's Show setting, a formula
    /// by its result, any other node by its text), a Date field's text by its
    /// label, and any other text as it is.
    static func text(of value: String, field: String, in s: GraphSnapshot) -> String {
        if s.nodes[value] != nil {
            switch FieldsView.shown(value, field: field, in: s) {
            case .result(let t), .error(let t), .node(let t), .text(let t): return t.trimmingCharacters(in: .whitespaces)
            }
        }
        if s.fields[field]?.type == "date", let label = DateLabel.text(value, show: .init(s.fields[field]?.dateShow)) {
            return label
        }
        // A yes/no value in words, as its box reads to VoiceOver (#1782). The Mac
        // shows the stored "true" or "false" here today, which #1793 changes.
        if s.fields[field]?.type == "boolean" {
            return value.trimmingCharacters(in: .whitespaces) == "true" ? "Yes" : "No"
        }
        return value.trimmingCharacters(in: .whitespaces)
    }

    /// The path's line at each length, longest first: whole, then "… › " and
    /// the last crumbs, one fewer each time, never fewer than the last two, as
    /// the phone's search cuts a path (`SearchIndex.pathLine`).
    static func pathLines(_ crumbs: [String]) -> [String] {
        var out = [crumbs.joined(separator: " › ")]
        if crumbs.count > 2 {
            for kept in stride(from: crumbs.count - 1, through: 2, by: -1) {
                out.append("… › " + crumbs.suffix(kept).joined(separator: " › "))
            }
        }
        return out
    }
}

/// Group headings in a grouped list, a search's results (backlog #1792) or a
/// plain list's rows (#1803), as the Mac's `GroupHead` and `groupOf`
/// (`views.ts`) draw them. The Mac has already ordered the rows by the group's
/// field, so a heading falls before a row whose first value of that field
/// differs from the row's before it, in the same list.
enum GroupHeads {
    /// A group: the first value of the field. `key` is the node's id for a node
    /// value, `text:` and its text for any other value, and empty for a row with none.
    struct Heading: Equatable, Sendable {
        let key: String
        let label: String
        /// The node a node value is, which the heading opens; nil for a plain value or none.
        let node: String?
    }

    /// The heading a row's first value in `field` makes. A row with no value
    /// reads "No Stage", or "No value" for a field with no name, as the Mac's.
    /// A value block of the row's own (`own`, `Derived.ownValues`) and a Date
    /// value read as their text and open nothing, as the Mac reads them, so two
    /// rows that hold the same words stand in one group.
    static func heading(of node: SnapshotNode, field: String, in s: GraphSnapshot, own: Set<String>) -> Heading {
        let first = (node.fields ?? []).first { $0.field == field && !$0.values.isEmpty }?.values.first
        guard let value = first else {
            let name = s.fields[field]?.name.trimmingCharacters(in: .whitespaces) ?? ""
            return Heading(key: "", label: "No \(name.isEmpty ? "value" : name)", node: nil)
        }
        let label = ListInView.text(of: value, field: field, in: s)
        if let target = s.nodes[value], target.date == nil, !own.contains(value) {
            return Heading(key: value, label: label, node: value)
        }
        return Heading(key: "text:\(label)", label: label, node: nil)
    }

    /// One row as the page lists it: its row's id (a card's, in a Cards list),
    /// its node, the list it stands in (its row's parent key) and the node whose
    /// list it is, whose view's group heads it.
    struct Entry: Equatable, Sendable {
        let id: String
        let node: String
        let parent: String
        let list: String?
    }

    /// The heading before each row that starts a group, by the row's id: the
    /// first row of each list, and each row whose group differs from the one before it.
    static func headings(of entries: [Entry], in s: GraphSnapshot, own: Set<String>) -> [String: Heading] {
        var out: [String: Heading] = [:]
        var last: [String: String] = [:]
        for e in entries {
            guard let list = e.list, let field = s.nodes[list]?.view?.group, let node = s.nodes[e.node] else { continue }
            let h = heading(of: node, field: field, in: s, own: own)
            if last[e.parent] != h.key { out[e.id] = h }
            last[e.parent] = h.key
        }
        return out
    }

    /// A page's rows as entries, each card of a Cards line one, the rows of a formula's plain values left out.
    static func entries(of rows: [VisibleRow]) -> [Entry] {
        rows.flatMap { row -> [Entry] in
            // A drawn row starts no group: the Mac heads a group at its first row of the list's own (`DrawnTemplate`).
            if row.values != nil || row.drawn { return [] }
            guard let cards = row.cards else { return [Entry(id: row.id, node: row.node, parent: row.parent, list: row.list)] }
            return cards.filter { !$0.drawn }.map { Entry(id: $0.id, node: $0.node, parent: row.parent, list: row.list) }
        }
    }
}

/// A group's heading: a node value as a row's caption, muted and semibold, a plain
/// value or none as a label, as the Mac's `view-group-head` and `view-group-label`.
/// In a document it reads as a section heading.
struct GroupHeadView: View {
    let heading: GroupHeads.Heading
    var inDocument = false

    @Environment(Navigator.self) private var nav
    @ScaledMetric(relativeTo: .body) private var disc: CGFloat = 16
    private var column: CGFloat { TypeScale.bulletColumn(disc: disc) }

    var body: some View {
        Text(heading.label)
            .font(inDocument ? DocumentRowView.headingFont(1) : Face.text(.footnote, weight: .semibold))
            .foregroundStyle(inDocument ? Ink.ink : Ink.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, inDocument ? 22 : 16)
            .padding(.bottom, inDocument ? 2 : 0)
            .padding(.leading, inDocument ? 0 : TypeScale.textStart(column: column))
            .contentShape(Rectangle())
            .onTapGesture { if let node = heading.node { nav.open(node) } }
            .accessibilityAddTraits(.isHeader)
    }
}

/// A search result's path above it, when its search shows paths: the crumbs in
/// the footnote face, faint, on one line, as the phone's search draws a path. A
/// path too long for the line keeps its last crumbs whole.
struct ResultPathLine: View {
    let crumbs: [String]

    var body: some View {
        let lines = ListInView.pathLines(crumbs)
        ViewThatFits(in: .horizontal) {
            ForEach(lines, id: \.self) { Text($0).lineLimit(1) }
            Text(lines.last ?? "").lineLimit(1).truncationMode(.head)
        }
        .font(Face.text(.footnote))
        .foregroundStyle(Ink.muted)
        .accessibilityLabel(crumbs.joined(separator: ", "))
    }
}

/// A list's view chip, under its open row and its page's title: the Mac's
/// words, a filter's count among them, in a footnote line.
struct ViewChipLine: View {
    let chip: ListInView.Chip

    var body: some View {
        Text(chip.words)
            .font(Face.text(.footnote))
            .foregroundStyle(Ink.muted)
            .accessibilityLabel(chip.said)
    }
}
