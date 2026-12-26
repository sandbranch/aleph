import SwiftUI

/// A search result's decoration on its row (docs/plans/m5-phone-search.md,
/// decision 14): what was typed, the words a typo was read as, the path's crumbs
/// under it, and the results' column in points, which sets how much four lines hold.
nonisolated struct RowSearch: Sendable {
    let query: String
    let near: [String]
    let crumbs: [String]?
    var width: CGFloat = 0
}

/// One row of a page's outline: the bullet, which opens the row's children
/// in place, a task's box, the text with its tags, the note, and, while
/// open, the fields. A tap anywhere else opens the row's node. A capture
/// the Mac hasn't filed is a row too, faded, with a clock for its bullet.
/// A card of a Cards list is a row too, dressed as one (`card`).
struct RowView: View {
    let row: VisibleRow
    let node: SnapshotNode
    let isOpen: Bool
    var pending = false
    /// Set on a search's result: its matches marked, its text cut to four lines, its tags and path under it.
    var search: RowSearch? = nil
    /// A search's result new since its last look: a light wash on the row.
    var fresh = false
    /// The heading of the group this result starts, in a grouped search (backlog #1792).
    var head: GroupHeads.Heading? = nil
    /// Set on a card of a list laid out as Cards (backlog #1773): its picture across its top, its fields under its
    /// text, and the card's frame. A card stays closed, and a tap anywhere on it, its bullet too, opens its node.
    var card: CardDress? = nil
    let toggle: () -> Void

    @Environment(Graph.self) private var graph
    @Environment(Navigator.self) private var nav
    /// The page the row is shown on, which its properties' fold is kept under (`PropertiesFold`).
    @Environment(\.propertiesPage) private var page
    /// The first line's height, which the bullet and the box centre on.
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 22
    /// Half the space between two rows, above and below each.
    @ScaledMetric(relativeTo: .body) private var gap: CGFloat = 6
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The bullet's column, which grows with the bullet's disc (backlog #1806).
    @ScaledMetric(relativeTo: .body) private var disc: CGFloat = 16
    private var column: CGFloat { TypeScale.bulletColumn(disc: disc) }
    /// Face's body and footnote at the default size, scaled as the text is:
    /// what the four lines and the note's two hold (`MatchLine.budget`).
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 17
    @ScaledMetric(relativeTo: .footnote) private var noteSize: CGFloat = 13

    /// The desktop's 24 px a level.
    static let indent: CGFloat = 24

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // A group's heading stands over its first result, outside the row's own tap (backlog #1792).
            if let head {
                GroupHeadView(heading: head)
                    .padding(.leading, CGFloat(row.depth) * Self.indent)
            }
            rowBody
        }
    }

    private var rowBody: some View {
        VStack(alignment: .leading, spacing: 0) {
            // A card's picture, across its top and flush with its sides, above its path and its row.
            if let card, let picture = card.picture {
                CardPicture(path: picture, fit: card.fit)
            }
            VStack(alignment: .leading, spacing: 0) {
                // Its path above it, lined up with its text, when it is a result of a search that shows paths (backlog #1778).
                if let crumbs = resultPath {
                    HStack(spacing: 0) {
                        // Past the row's number, so the path lines up with its text.
                        if let number = row.number { RowNumberView(number: number).hidden().frame(height: 0).padding(.trailing, 6) }
                        ResultPathLine(crumbs: crumbs)
                    }
                    .padding(.leading, TypeScale.textStart(column: column))
                } else if row.relation {
                    // A page's relation entry: its path in the page's own style, drawn as the row comes on screen (backlog #1801).
                    PagePath(id: row.node, place: row.place)
                        .padding(.leading, TypeScale.textStart(column: column))
                }
                rowLine
            }
            .padding(card == nil ? EdgeInsets(top: gap, leading: 0, bottom: gap, trailing: 0) : Cards.inset)
        }
        .opacity(pending ? 0.6 : 1)
        .padding(.top, row.ruled ? ListRule.space : 0)
        .padding(.leading, CGFloat(row.depth) * Self.indent)
        .modifier(RowGround(depth: row.depth, fresh: fresh, card: card != nil))
        .overlay(alignment: .top) { if row.ruled { ListRule(depth: row.depth) } }
        .onTapGesture { if opensPage { nav.open(shownId) } }
    }

    /// Whether a tap opens the row's page. A capture the Mac hasn't filed has none yet, nor a row its day draws
    /// from its Template (`DrawnTemplate`), which is no node's until the Mac makes its copy.
    private var opensPage: Bool { !pending && !row.drawn }

    /// The row's line: the bullet, its number, a task's box, the text, the note and, while open, the fields.
    private var rowLine: some View {
        HStack(alignment: .top, spacing: 0) {
            bullet
            if let number = row.number {
                RowNumberView(number: number, besideCode: node.kind == "code")
                    .padding(.trailing, 6)
            }
            if let task = node.task {
                TaskBox(done: task == "done")
                    .frame(height: line)
                    .padding(.leading, 2)
                    .padding(.trailing, 8)
                    // Its state is the row's value (`speaking`).
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 3) {
                if let s = search {
                    let budget = MatchLine.budget(lines: 4, width: textWidth(s), size: bodySize)
                    let ranges = SearchWords.matchRanges(shown.title, s.query, s.near)
                    let from = MatchLine.cut(shown, query: s.query, ranges: ranges, line: budget, before: MatchLine.lead(budget: budget))
                    speaking(RowContent(id: shownId, node: shown, marks: ranges, from: from, showTags: false, lines: 4, counted: !row.drawn, spoken: spoken))
                    let chips = RowText.chips(shown.tags, of: graph.snapshot?.tags ?? [:])
                    if chips != nil || s.crumbs != nil {
                        // The chips whole, then the path, a long one keeping its end (decision 17).
                        // The chips wrap when they outgrow the line, and at the accessibility sizes the path goes under them (backlog #1806).
                        let stacked = TypeScale.stacksFieldNames(typeSize)
                        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 0))
                        layout {
                            if let chips {
                                // Said as words in the row's label.
                                RowText.chipText(chips).textRenderer(TagChipGrounds())
                                    .fixedSize(horizontal: false, vertical: true)
                                    .layoutPriority(1)
                                    .accessibilityHidden(true)
                            }
                            if chips != nil, s.crumbs != nil, !stacked {
                                Text("  ").font(Face.text(.footnote)).accessibilityHidden(true)
                            }
                            if let crumbs = s.crumbs {
                                Text(SearchIndex.pathLine(crumbs, limit: pathLimit(s, tags: stacked ? [] : shown.tags ?? [])))
                                    .font(Face.text(.footnote))
                                    .foregroundStyle(Ink.muted)
                                    .lineLimit(1)
                                    .truncationMode(.head)
                            }
                        }
                    }
                } else {
                    // A card shows its fields under its text, so its row's end holds none (backlog #1773).
                    speaking(RowContent(id: shownId, node: shown, details: card == nil ? resultDetails : nil, counted: !row.drawn, spoken: spoken))
                    if let fields = card?.fields, !fields.isEmpty {
                        CardFields(fields: fields)
                            .padding(.top, 1)
                    }
                    // Its pictures under its text, above its note, as the Mac's figures (backlog #1771).
                    RowPictures(node: shown)
                    // A web link's card, where the Mac shows one (backlog #1772); none on a search's result.
                    LinkCardsView(node: shown)
                }
                if let note = node.note, !note.isEmpty {
                    if let s = search {
                        let noteBudget = MatchLine.budget(lines: 2, width: textWidth(s), size: noteSize)
                        let noteMarks = SearchWords.matchRanges(note, s.query, s.near)
                        let from = MatchLine.start(note, s.query, noteMarks, line: noteBudget, before: MatchLine.lead(budget: noteBudget))
                        RowFace(family: .text, style: .footnote).note(RowText.marked(note, noteMarks, from: from), at: typeSize)
                            .foregroundStyle(Ink.muted)
                            .lineSpacing(2)
                            .lineLimit(2)
                            // Said whole in the row's label.
                            .accessibilityHidden(true)
                    } else {
                        RowFace(family: .text, style: .footnote).note(AttributedString(note), at: typeSize)
                            .foregroundStyle(Ink.muted)
                            .lineSpacing(2)
                            .accessibilityHidden(true)
                    }
                }
                if isOpen, let s = graph.snapshot {
                    let lines = FieldTable.lines(of: node, in: s)
                    if !lines.isEmpty {
                        FieldsView(node: node, lines: lines, place: PropertiesFold.row(row.id, on: page))
                            .padding(.top, 3)
                    }
                    // Its list's view chip, between its fields and its rows, as the Mac's. A drawn row's copy takes no view.
                    if !row.drawn, let chip = ListInView.chip(of: row.node, in: s) {
                        ViewChipLine(chip: chip)
                    }
                }
            }
            Spacer(minLength: 0)
        }
    }

    /// The result's path, when its search shows paths: worked out from the rows that hold it (`SearchIndex.crumbs`).
    private var resultPath: [String]? {
        ListInView.showsPath(row.list, in: graph.snapshot) ? graph.search.shownCrumbs(of: row.node) : nil
    }

    /// The row's values in the fields its list shows, at the end of its line.
    private var resultDetails: String? {
        guard let s = graph.snapshot, let view = row.list.flatMap({ s.nodes[$0]?.view }) else { return nil }
        return ListInView.details(of: node, fields: ListInView.shownFields(view), in: s)
    }

    /// The row's text column among Search's results: its width less the bullet's
    /// column (24 at the default size, and 4) and a task's box with its padding; 0 while unknown.
    private func textWidth(_ s: RowSearch) -> CGFloat {
        s.width <= 0 ? 0 : s.width - TypeScale.textStart(column: column) - (node.task != nil ? line + 2 : 0)
    }

    /// What the path's line holds beside the tag chips: one footnote line,
    /// less each chip (its name and 4 for its icon and gaps) and the 2 spaces before the path.
    private func pathLimit(_ s: RowSearch, tags: [String]) -> Int {
        let line = MatchLine.budget(lines: 1, width: textWidth(s), size: noteSize)
        return line - tags.reduce(0) { $0 + $1.utf16.count + 4 } - (tags.isEmpty ? 0 : 2)
    }

    /// Whether the row holds rows to show under it. A capture the Mac hasn't filed holds nothing yet, whatever its tags give.
    private var holds: Bool {
        !row.cycle && (row.holds ?? Outline.hasContent(node, in: pending ? nil : graph.snapshot))
    }

    private var bullet: some View {
        let content = holds
        return Bullet(glyph: glyph, tint: tint, haloStops: haloStops, closedWithContent: content && !isOpen)
            .frame(height: line)
            .frame(width: column, alignment: .leading)
            .padding(.trailing, 4)
            // The bullet's hit area is 44 by 44 pt at least, whatever is drawn.
            .contentShape(TapArea())
            .onTapGesture {
                if card != nil { if opensPage { nav.open(shownId) } } else if content { toggle() } else if opensPage { nav.open(row.node) }
            }
            // VoiceOver reaches it through the row: its kind in the row's label, its state in the
            // row's value, and Expand or Collapse among the row's actions (`speaking`).
            .accessibilityHidden(true)
    }

    /// What VoiceOver says for the row (`Spoken`): its text, then its kind, tags, task count, the values
    /// its search shows and its note.
    private var spoken: String {
        (row.number.map { "\($0.text), " } ?? "") + Spoken.label(
            text: Spoken.text(of: shown, isTag: graph.derived.tagOf[shownId] != nil, calendarName: graph.derived.calendar[shownId]?.name),
            kind: Spoken.kind(glyph), tags: shown.tags, count: row.drawn ? nil : graph.derived.taskCounts[shownId],
            details: card == nil ? resultDetails : nil, note: node.note
        )
    }

    /// The row as one element for VoiceOver, on its text: its task's state and, with rows under it,
    /// whether they show as its value; a double tap opens its page, as a tap does; the bullet's
    /// Expand or Collapse is an action. A card stays closed, and a capture the Mac hasn't filed, or a row
    /// its day draws from its Template, opens nothing.
    private func speaking(_ content: some View) -> some View {
        let opens = holds && card == nil
        return content
            .accessibilityValue(Spoken.value(task: node.task, open: opens ? isOpen : nil))
            .accessibilityAddTraits(opensPage ? .isButton : [])
            .accessibilityAction { if opensPage { nav.open(shownId) } }
            .accessibilityActions {
                if opens { Button(isOpen ? "Collapse" : "Expand", action: toggle) }
            }
            .accessibilityHint(pending ? "Waiting for the Mac to file it" : row.drawn ? DrawnTemplate.hint : "")
    }

    /// A link alone on a row, nothing under it, drawn as its node's clone
    /// stands for the node: its text, tags and colour, and a tap opens it,
    /// as any clone's (docs/plans/exact-clones.md, revised 2026-11-19). A
    /// link with rows under it is a row of its own, and never takes `clone`.
    private var standsFor: String? {
        guard row.clone, RowText.isSoleLink(node), case .link(let id) = node.runs?.first?.kind,
              graph.snapshot?.nodes[id] != nil else { return nil }
        return id
    }

    private var shownId: String { standsFor ?? row.node }

    private var shown: SnapshotNode { standsFor.flatMap { graph.snapshot?.nodes[$0] } ?? node }

    /// The diamond marks a clone alone: a row of a node with two or more
    /// places, its rows and the fields that hold it
    /// (docs/plans/exact-clones.md, revised 2026-11-19).
    private var glyph: Bullet.Glyph {
        if pending { return .pending }
        if row.cycle { return .cycle }
        if node.kind == "search" { return .search }
        if node.kind == "formula" { return .formula }
        if graph.derived.tagOf[row.node] != nil { return .tag }
        if let field = graph.snapshot?.fields[row.node] { return .field(type: field.type) }
        if row.clone { return .diamond }
        return .dot
    }

    /// A tag's own row takes its own colour; a tagged row the mix of its
    /// tags' colours, as the desktop's bullet (`TagColors.bullet`).
    private var tint: Color? {
        if let tag = graph.derived.tagOf[row.node] { return TagColors.paint(graph.snapshot?.tags[tag]?.color).bullet }
        guard let names = shown.tags, !names.isEmpty else { return nil }
        return TagColors.bullet(names.map { graph.snapshot?.tags[$0]?.color })
    }

    /// The halo of a row with several coloured tags: a ring through their
    /// colours in the order they stand on the row (`TagColors.halo`), as the
    /// desktop's. Nil for a tag's own row, one tag or none: the halo is then
    /// the bullet's tint.
    private var haloStops: [Gradient.Stop]? {
        guard graph.derived.tagOf[row.node] == nil, let names = shown.tags else { return nil }
        return TagColors.halo(names.map { graph.snapshot?.tags[$0]?.color })
    }
}

extension SnapshotNode {
    /// A capture's row as it will land: its text, tags, note and box.
    init(pending c: PhoneCapture) {
        self.init(
            title: c.draft.content, runs: nil, kind: nil, note: c.draft.note.isEmpty ? nil : c.draft.note,
            task: c.draft.task, closedAt: nil, created: c.draft.createdAt, updated: c.draft.createdAt,
            tags: c.draft.tags.isEmpty ? nil : c.draft.tags, aliases: nil, fields: nil, rows: nil, results: nil, orphan: nil
        )
    }
}

/// The captures of a day the Mac hasn't filed, as rows at the day's end.
struct PendingRows: View {
    let day: String

    @Environment(Graph.self) private var graph

    var body: some View {
        ForEach(graph.pending(on: day), id: \.draft.id) { c in
            RowView(
                row: VisibleRow(id: "pending:\(c.draft.id)", node: c.draft.id, depth: 0, clone: false, cycle: false),
                node: SnapshotNode(pending: c), isOpen: false, pending: true
            ) {}
            .transition(.opacity)
        }
    }
}

/// A row's text: a code block in its box, a quote with its rule, any other
/// row its runs and tags.
struct RowContent: View {
    let id: String
    let node: SnapshotNode
    /// The face its text is set in: its font, the middle its chips centre on, its keys' face.
    var face: RowFace = .body
    /// A search's matches, and where the text starts (`RowText.text`); a code block takes neither.
    var marks: [Range<Int>] = []
    var from = 0
    var showTags = true
    /// At most this many lines, on a search's result.
    var lines: Int? = nil
    /// The values of the fields a saved search shows, muted after the text and its tags (backlog #1778).
    var details: String? = nil
    /// Whether its task count shows: a row its day draws from its Template shows none, since its copy holds no task.
    var counted = true
    /// What VoiceOver says for it: its row's words, when a row passes them (`RowView`); else its text,
    /// its tags as words, its task count and the values its search shows (backlog #1805).
    var spoken: String? = nil

    @Environment(Graph.self) private var graph
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Leading near the desktop's line 1.5.
    @ScaledMetric(relativeTo: .body) private var leading: CGFloat = 3

    /// One element for VoiceOver, its tag chips said as words, each link in its text an action that opens it.
    var body: some View {
        drawn
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(spoken ?? Spoken.label(
                text: Spoken.text(of: node, isTag: graph.derived.tagOf[id] != nil, calendarName: graph.derived.calendar[id]?.name),
                tags: showTags ? node.tags : nil, count: counted ? graph.derived.taskCounts[id] : nil, details: details
            ))
            .accessibilityActions {
                ForEach(Spoken.links(of: node, tags: showTags ? graph.snapshot?.tags ?? [:] : [:]), id: \.self) { link in
                    Button(link.name) { openURL(link.url) }
                }
            }
    }

    @ViewBuilder private var drawn: some View {
        switch node.kind {
        case "code":
            // Coloured by its language as the desktop does (`CodeTokens`); plain when it has none.
            let code = node.runs?.first?.s ?? node.title
            Text(Face.keyed(CodeTokens.attributed(code, language: node.codeLanguage) ?? AttributedString(code), .callout))
                .font(Face.code(.callout))
                .lineLimit(lines)
                .padding(.vertical, 6)
                .padding(.horizontal, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Ink.codeGround, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        case "formula" where node.formula != nil:
            FormulaRest(formula: node.formula!, font: face.font)
        case "quote":
            text
                .padding(.leading, 6)
                .overlay(alignment: .leading) {
                    Rectangle().fill(Ink.ruleStrong).frame(width: 3)
                }
        default:
            text
        }
    }

    /// The row's task count after its text, in the faint caption face, when its list holds tasks (#1780).
    private var count: Text? {
        guard counted, let c = graph.derived.taskCounts[id] else { return nil }
        return Text(" \(Text(c.label).font(Face.text(.caption)).monospacedDigit().foregroundStyle(Ink.muted))")
    }

    /// The values a saved search shows, after an en space, in the footnote face and the muted ink: the Mac's caption at the row's end.
    private var detailsText: Text? {
        guard let details else { return nil }
        return Text("\u{2002}\(Text(details).font(Face.text(.footnote)).monospacedDigit().foregroundStyle(Ink.muted))")
    }

    @ViewBuilder private var text: some View {
        let words = RowText.text(
            of: node, tags: graph.snapshot?.tags ?? [:], icons: graph.siteIcons, isTag: graph.derived.tagOf[id] != nil,
            showTags: showTags, marks: marks, from: from,
            calendarName: graph.derived.calendar[id]?.name, linkIcon: { graph.snapshot?.nodes[$0]?.icon },
            linkLook: { LinkLook.look(of: $0, in: graph.snapshot, tagOf: graph.derived.tagOf) },
            keys: face.keys(at: typeSize)
        )
        // Joined only when there is something to join: a join is a localized key, scanned at each layout (backlog #1818).
        let count = self.count, details = detailsText
        let line = count == nil && details == nil ? words : Text("\(words)\(count ?? Text(verbatim: ""))\(details ?? Text(verbatim: ""))")
        let text = line
            .font(face.font)
            .lineLimit(lines)
            .lineSpacing(leading)
            .foregroundStyle(Ink.ink)
            .tint(Ink.accentHover)
            .fixedSize(horizontal: false, vertical: true)
        // Only a row with chips or inline code draws through the renderer that grounds them.
        if showTags && node.tags?.isEmpty == false || RowText.holdsCode(node) {
            text.textRenderer(TagChipGrounds(reference: face.reference))
        } else {
            text
        }
    }
}

/// A row's ground: the wash of a search's new result, and the guides at its depth. A card's is clear, or the
/// wash when it is new, inside a 1 pt hairline with the Mac's corner (design-system D155), as tall as its line.
private struct RowGround: ViewModifier {
    let depth: Int
    let fresh: Bool
    let card: Bool

    func body(content: Content) -> some View {
        if card {
            let shape = RoundedRectangle(cornerRadius: Cards.corner, style: .continuous)
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .background { if fresh { Ink.newWash } }
                .clipShape(shape)
                .overlay { shape.strokeBorder(Ink.rule, lineWidth: 1) }
                .contentShape(shape)
        } else {
            content
                .background { if fresh { RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Ink.newWash) } }
                .background(alignment: .leading) { RowGuides(depth: depth) }
                .contentShape(Rectangle())
        }
    }
}

/// The desktop's guides: a 1 pt line at each level a row is under.
struct RowGuides: View {
    let depth: Int

    var body: some View {
        ZStack(alignment: .leading) {
            ForEach(0..<depth, id: \.self) { level in
                Rectangle()
                    .fill(Ink.surfaceActive)
                    .frame(width: 1)
                    .offset(x: CGFloat(level) * RowView.indent + 10)
            }
        }
    }
}

/// The rule between the rows typed under a formula and its list (FX6,
/// docs/plans/fx6-nodes-and-lists.md, section 8): a 1 pt line at the rows' indent,
/// 4 pt clear of the row above it and of the list's first row, as the desktop's
/// `.formula-list.is-ruled`. The row it stands on makes room for it with `space`.
struct ListRule: View {
    let depth: Int

    /// The room the rule takes above its row: 4 pt, its 1 pt, and 4 pt.
    static let space: CGFloat = 9

    var body: some View {
        Rectangle()
            .fill(Ink.rule)
            .frame(height: 1)
            .padding(.leading, CGFloat(depth) * RowView.indent)
            .padding(.top, 4)
            .accessibilityHidden(true)
    }
}

/// The plain values of a formula's list (FX6, D30), under the rows typed there:
/// each a row of text with a faint dot, as the Mac shows it. A value is no node,
/// so a tap opens nothing; its text can be selected and copied.
struct FormulaItemsView: View {
    let row: VisibleRow
    let values: [String]

    /// A row's first line and the space around it, as `RowView` has them.
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 22
    @ScaledMetric(relativeTo: .body) private var gap: CGFloat = 6
    @ScaledMetric(relativeTo: .body) private var disc: CGFloat = 16
    private var column: CGFloat { TypeScale.bulletColumn(disc: disc) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(values.enumerated()), id: \.offset) { _, value in
                HStack(alignment: .top, spacing: 0) {
                    Bullet(glyph: .value)
                        .frame(height: line)
                        .frame(width: column, alignment: .leading)
                        .padding(.trailing, 4)
                        .accessibilityHidden(true)
                    Text(value)
                        .font(Face.text(.body))
                        .monospacedDigit()
                        .foregroundStyle(Ink.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                    Spacer(minLength: 0)
                }
                .padding(.vertical, gap)
            }
        }
        .padding(.top, row.ruled ? ListRule.space : 0)
        .padding(.leading, CGFloat(row.depth) * RowView.indent)
        .background(alignment: .leading) { RowGuides(depth: row.depth) }
        .overlay(alignment: .top) { if row.ruled { ListRule(depth: row.depth) } }
    }
}

