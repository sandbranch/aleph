import SwiftUI

/// A page's relations as the Mac draws them under its outline (backlog #1801): the heading Relations over Made
/// here and the sections an inverse name gives, the heading References over the rest, each group a fold titled
/// with its count, each entry a row with its path above it. A group with nothing in it, and a heading with no
/// group under it, are left out; Unlinked mentions start folded, the others open, as the Mac's.
///
/// The view's body is the headings, the folds and the rows as siblings, so a page's lazy stack builds the rows near
/// the screen only: a group of five thousand entries costs what the screen shows.
struct RelationSections: View {
    let groups: [RelationIndex.Group]

    @Environment(Graph.self) private var graph
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The folds flipped from the state they start in, by the group's key: the page keeps them while it shows.
    @State private var flipped: Set<String> = []

    var body: some View {
        if let s = graph.snapshot {
            let split = Self.split(groups)
            section("Relations", split.relations, in: s)
            section("References", split.references, in: s)
        }
    }

    /// Made here and the sections an inverse name gives come under Relations; every other group is a reference.
    static func split(_ groups: [RelationIndex.Group]) -> (relations: [RelationIndex.Group], references: [RelationIndex.Group]) {
        let isRelation = { (group: RelationIndex.Group) in group.kind == .madeHere || group.kind == .named }
        return (groups.filter(isRelation), groups.filter { !isRelation($0) })
    }

    /// Whether a group's fold starts open: all but Unlinked mentions, which the Mac keeps folded.
    static func startsOpen(_ kind: RelationIndex.Kind) -> Bool { kind != .unlinked }

    /// The groups of a day with no node of its own: what the snapshot dates on it, each a section a field.
    static func dated(_ groups: [DatedGroup]) -> [RelationIndex.Group] {
        groups.map { RelationIndex.Group(title: DatedIndex.heading($0.name), kind: .appearsAs, entries: $0.holders.map { RelationIndex.Entry(node: $0) }) }
    }

    private func isOpen(_ group: RelationIndex.Group) -> Bool {
        Self.startsOpen(group.kind) != (flipped.contains(group.key) != Self.flipsForScreenshots)
    }

    /// `-AlephFlipFolds YES` starts every fold in the other state, to check both by screenshot.
    private static var flipsForScreenshots: Bool {
        #if DEBUG
        UserDefaults.standard.bool(forKey: "AlephFlipFolds")
        #else
        false
        #endif
    }

    @ViewBuilder private func section(_ title: String, _ groups: [RelationIndex.Group], in s: GraphSnapshot) -> some View {
        if !groups.isEmpty {
            SectionHeading(title: title)
            ForEach(groups, id: \.key) { group in
                let open = isOpen(group)
                FoldHeader(title: group.title, count: group.entries.count, open: open) { toggle(group.key) }
                if open {
                    ForEach(group.entries, id: \.self) { entry in
                        if let node = s.nodes[entry.node] {
                            RowView(
                                row: VisibleRow(id: "\(group.key):\(entry.node)@\(entry.place ?? "")", node: entry.node, depth: 0, clone: false, cycle: false, relation: true, place: entry.place),
                                node: node, isOpen: false
                            ) {}
                            .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
                        }
                    }
                }
            }
        }
    }

    private func toggle(_ key: String) {
        withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy) {
            if flipped.contains(key) { flipped.remove(key) } else { flipped.insert(key) }
        }
    }
}

/// "Relations" or "References": the Mac's `references-heading`, the caption size, semibold, in capitals with
/// their letters spaced, faint. A heading for VoiceOver.
private struct SectionHeading: View {
    let title: String

    var body: some View {
        Text(title)
            .font(Face.text(.caption, weight: .semibold))
            .textCase(.uppercase)
            .tracking(0.5)
            .foregroundStyle(Ink.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 32)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A fold's title line: the chevron, which turns down as the fold opens, the group's title and its count in
/// brackets, as the Mac's disclosure toggle. The chevron stands in the bullet's column, centred on the bullets of
/// the rows under it, and its middle is the middle of the title's capitals; the count shares the title's baseline.
struct FoldHeader: View {
    let title: String
    /// Nil for a fold that counts nothing, the Properties heading.
    let count: Int?
    let open: Bool
    /// The width the chevron's column takes before the title: the text column's start under a page's bullets, the default.
    /// A smaller one stands the title nearer, for a fold inside a row's text column.
    var lead: CGFloat? = nil
    /// A heading that stands over a table, not between rows: less room above and below.
    var tight = false
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The caption's size at the default Dynamic Type step, scaled as the text is.
    @ScaledMetric(relativeTo: .caption) private var em: CGFloat = 12
    @ScaledMetric(relativeTo: .body) private var disc: CGFloat = 16
    private var column: CGFloat { TypeScale.bulletColumn(disc: disc) }

    /// The height of the title's capitals: the face's own measure, the Mac's alignment reference.
    private var capHeight: CGFloat {
        em * (UIFont(name: "Geist-SemiBold", size: 100)?.capHeight ?? 71) / 100
    }

    var body: some View {
        let chevron = Chevron()
            .stroke(Ink.faint, style: StrokeStyle(lineWidth: em * 0.14, lineCap: .round, lineJoin: .round))
            .frame(width: em * 0.32, height: em * 0.62)
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                chevron
                    .rotationEffect(.degrees(open ? 90 : 0))
                    .animation(reduceMotion ? nil : .snappy, value: open)
                    // Centred on the bullets under it, whose frame is the width of the first 20 points.
                    .padding(.leading, TypeScale.bulletFrame(disc: disc) / 2 - em * 0.16)
                    // The chevron's middle on the capitals' middle: its baseline is half its height
                    // and half the capitals' height below its top.
                    .alignmentGuide(.firstTextBaseline) { _ in em * 0.31 + capHeight / 2 }
                    .frame(width: lead ?? TypeScale.textStart(column: column), alignment: .leading)
                    .accessibilityHidden(true)
                Text(verbatim: title)
                    .font(Face.text(.caption, weight: .semibold))
                    .foregroundStyle(Ink.muted)
                if let count {
                    Text(verbatim: "  (\(count))")
                        .font(Face.text(.caption))
                        .foregroundStyle(Ink.muted)
                }
            }
            .padding(.vertical, tight ? 6 : 11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(count.map { Spoken.fold(title: title, count: $0) } ?? title)
        .accessibilityValue(Spoken.value(task: nil, open: open))
    }
}

/// The disclosure chevron, pointing right: two strokes meeting at the middle of the right edge.
private nonisolated struct Chevron: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        return p
    }
}
