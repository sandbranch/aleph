import SwiftUI

/// A row of a node read as a document (docs/plans/document-view.md, part 5): no bullet and no indent,
/// a heading for a row with rows, its size falling with its depth, a paragraph for one without,
/// a task keeping its box. A tap opens the row's node.
struct DocumentRowView: View {
    let row: DocumentRow
    let node: SnapshotNode

    @Environment(Navigator.self) private var nav
    @Environment(Graph.self) private var graph
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The first line's height, which a task's box centres on.
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 22
    @ScaledMetric(relativeTo: .body) private var gap: CGFloat = 6

    /// The type of a heading by its depth: the titles' serif for the first two, then Geist semibold.
    static func headingFont(_ depth: Int) -> Font { headingFace(depth).font }

    static func headingFace(_ depth: Int) -> RowFace {
        switch depth {
        case 1: RowFace(family: .title, style: .title3)
        case 2: RowFace(family: .title, style: .headline)
        case 3: RowFace(family: .text, style: .headline, weight: .semibold)
        default: RowFace(family: .text, style: .body, weight: .semibold)
        }
    }

    /// The result's path, when its search shows paths.
    private var resultPath: [String]? {
        ListInView.showsPath(row.list, in: graph.snapshot) ? graph.search.shownCrumbs(of: row.node) : nil
    }

    /// The row's values in the fields its list shows.
    private var resultDetails: String? {
        guard let s = graph.snapshot, let view = row.list.flatMap({ s.nodes[$0]?.view }) else { return nil }
        return ListInView.details(of: node, fields: ListInView.shownFields(view), in: s)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            // A result's path above it, when its search shows paths, as on an outline's result (backlog #1792).
            if let crumbs = resultPath {
                ResultPathLine(crumbs: crumbs)
            }
            HStack(alignment: .top, spacing: 8) {
                if let number = row.number, let depth = row.heading {
                    RowNumberView(number: number, face: Self.headingFace(depth), besideCode: node.kind == "code")
                }
                if let task = node.task {
                    // Its state is the row's value.
                    TaskBox(done: task == "done").frame(height: line).accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 3) {
                    if let depth = row.heading {
                        speaking(RowContent(id: row.node, node: node, face: Self.headingFace(depth), counted: !row.drawn, spoken: spoken(details: nil)))
                    } else {
                        speaking(RowContent(id: row.node, node: node, details: resultDetails, counted: !row.drawn, spoken: spoken(details: resultDetails)))
                    }
                    // Its pictures under its text, as on an outline's row (backlog #1771).
                    RowPictures(node: node)
                }
                Spacer(minLength: 0)
            }
            // A web link's card, where the Mac shows one (backlog #1772).
            LinkCardsView(node: node)
            if let note = node.note, !note.isEmpty {
                RowFace(family: .text, style: .footnote).note(AttributedString(note), at: typeSize)
                    .foregroundStyle(Ink.muted)
                    .lineSpacing(2)
                    // Said in the row's label.
                    .accessibilityHidden(true)
            }
        }
        .padding(.top, row.heading == nil ? gap : gap + 14)
        .padding(.bottom, gap)
        .contentShape(Rectangle())
        // A row the day draws from its Template is no node's yet, so it opens nothing.
        .onTapGesture { if !row.drawn { nav.open(row.node) } }
    }

    /// What VoiceOver says for the row (`Spoken`): its text, tags, task count, the values its search shows and its note.
    private func spoken(details: String?) -> String {
        (row.number.map { "\($0.text), " } ?? "") + Spoken.label(
            text: Spoken.text(of: node, isTag: graph.derived.tagOf[row.node] != nil, calendarName: graph.derived.calendar[row.node]?.name),
            tags: node.tags, count: row.drawn ? nil : graph.derived.taskCounts[row.node], details: details, note: node.note
        )
    }

    /// The row as one element for VoiceOver, on its text: a heading for a row with rows, its task's state
    /// as its value, and a double tap that opens its page, as a tap does (backlog #1805).
    private func speaking(_ content: some View) -> some View {
        // A row its day draws from its Template opens nothing, so it is no button.
        let opens: AccessibilityTraits = row.drawn ? [] : .isButton
        return content
            .accessibilityValue(Spoken.value(task: node.task, open: nil))
            .accessibilityAddTraits(row.heading == nil ? opens : opens.union(.isHeader))
            .accessibilityAction { if !row.drawn { nav.open(row.node) } }
            .accessibilityHint(row.drawn ? DrawnTemplate.hint : "")
    }
}
