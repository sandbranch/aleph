import SwiftUI

// A node's own properties as the Mac's Properties table draws them (backlog #1892): the heading Properties
// with a chevron that folds it, then a bordered table, a row to each field with a rule between rows, the
// field's name and its bullet in the colour of the tag that brings it on the left, its values on the right.

/// Where a node's properties are drawn: its page, or one of its rows. The fold is kept for each place on its
/// own, as the Mac keeps it for each placement (`propertiesCollapseKey`), so a node in two places folds in two.
nonisolated enum PropertiesFold {
    private static let defaultsKey = "AlephFoldedProperties"

    /// The key of a page's table.
    static func page(_ id: String) -> String { "page:\(id)" }

    /// The key of an open row's table: the row's path on the page it is shown on.
    static func row(_ id: String, on page: String) -> String { "row:\(page)/\(id)" }

    /// Whether the table in `place` is folded. A table starts open, as the Mac's does (`:props` keys start expanded).
    static func isFolded(_ place: String, in defaults: UserDefaults = .standard) -> Bool {
        (defaults.stringArray(forKey: defaultsKey) ?? []).contains(place)
    }

    static func set(_ place: String, folded: Bool, in defaults: UserDefaults = .standard) {
        var kept = defaults.stringArray(forKey: defaultsKey) ?? []
        kept.removeAll { $0 == place }
        if folded { kept.append(place) }
        defaults.set(kept, forKey: defaultsKey)
    }
}

/// The page a row is shown on, which its table's fold is kept under.
private struct PropertiesPageKey: EnvironmentKey {
    static let defaultValue = ""
}

extension EnvironmentValues {
    var propertiesPage: String {
        get { self[PropertiesPageKey.self] }
        set { self[PropertiesPageKey.self] = newValue }
    }
}

/// A node's properties: the heading and, unless it is folded, the table. The lines are `FieldTable`'s: a field's
/// current name, then its values, a value that is a node a link to it; a time Aleph fills in, in the muted ink;
/// or "Required" on an empty field a tag requires, as the Mac marks it.
struct FieldsView: View {
    let node: SnapshotNode
    let lines: [FieldTable.Line]
    /// Where it is drawn (`PropertiesFold`), the key its fold is kept under.
    let place: String
    /// A page's heading stands in the bullets' column over its rows; an open row's table is already inside its text column.
    var onPage = false

    @Environment(Graph.self) private var graph
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL
    @State private var folded: Bool
    @ScaledMetric(relativeTo: .body) private var disc: CGFloat = 16
    /// The names' column, which grows with the text it holds (backlog #1806).
    private var nameColumn: CGFloat { TypeScale.nameColumn(at: typeSize) }

    init(node: SnapshotNode, lines: [FieldTable.Line], place: String, onPage: Bool = false) {
        self.node = node
        self.lines = lines
        self.place = place
        self.onPage = onPage
        _folded = State(initialValue: PropertiesFold.isFolded(place))
    }

    /// The table's border and the rules between its rows: the Mac's `--color-surface-2`.
    static let corner: CGFloat = 14
    private static let inset: CGFloat = 6

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            FoldHeader(title: "Properties", count: nil, open: !folded, lead: onPage ? nil : 28, tight: true) { toggle() }
            if !folded {
                table
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
            }
        }
    }

    private func toggle() {
        withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy) { folded.toggle() }
        PropertiesFold.set(place, folded: folded)
    }

    private var table: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.enumerated()), id: \.element.field) { index, line in
                if index > 0 { Rectangle().fill(Ink.surfaceActive).frame(height: 1) }
                tableRow(line)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay { RoundedRectangle(cornerRadius: Self.corner, style: .continuous).strokeBorder(Ink.surfaceActive, lineWidth: 1) }
        .padding(.bottom, 4)
        .font(Face.text(.subheadline))
    }

    /// A field's name, after its bullet in the colour of the tag that brings it, a tap on either opening the property's page.
    private func key(_ line: FieldTable.Line) -> some View {
        let name = graph.snapshot?.fields[line.field]?.shownName ?? line.field
        let type = graph.snapshot?.fields[line.field]?.type ?? ""
        return HStack(alignment: .top, spacing: 4) {
            Bullet(glyph: .field(type: type), tint: tint(of: line.field))
                .frame(height: firstLine)
            Text(name).foregroundStyle(Ink.muted)
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: TypeScale.stacksFieldNames(typeSize) ? nil : nameColumn, alignment: .leading)
        }
        .contentShape(Rectangle())
        .onTapGesture { openURL(RowText.url(of: line.field)) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityAddTraits(.isButton)
        .accessibilityHint("Opens the property’s page")
    }

    @ScaledMetric(relativeTo: .subheadline) private var firstLine: CGFloat = 20

    /// The colour of the tag that brings a field, as the Mac tints its name's bullet; none for a field the node holds alone.
    private func tint(of field: String) -> Color? {
        guard let s = graph.snapshot else { return nil }
        let tag = Self.tag(bringing: field, to: node, in: s)
        return tag.map { TagColors.paint(s.tags[$0]?.color).bullet }
    }

    /// The first of the node's tags, those it implies first as `FieldTable` orders them, whose fields hold `field`.
    static func tag(bringing field: String, to node: SnapshotNode, in s: GraphSnapshot) -> String? {
        ((node.implied ?? []) + (node.tags ?? [])).first { tag in s.tags[tag]?.fields?.contains { $0.field == field } == true }
    }

    @ViewBuilder private func tableRow(_ line: FieldTable.Line) -> some View {
        Group {
            if TypeScale.stacksFieldNames(typeSize) {
                // The accessibility sizes: the name above its value, both the row's whole width.
                VStack(alignment: .leading, spacing: 0) {
                    key(line)
                    cell(line).padding(.leading, TypeScale.bulletFrame(disc: disc) + 4)
                }
            } else {
                HStack(alignment: .top, spacing: 8) {
                    key(line)
                    cell(line).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .padding(.horizontal, Self.inset)
        .padding(.vertical, 5)
    }

    @ViewBuilder private func cell(_ line: FieldTable.Line) -> some View {
        switch line.cell {
        case .values(let values):
            if let ticks = Self.ticks(values, field: line.field, in: graph.snapshot) {
                // A yes/no value is the task's box, read only: ticked for yes (#1782).
                HStack(spacing: 6) {
                    ForEach(Array(ticks.enumerated()), id: \.offset) { _, yes in
                        TaskBox(done: yes)
                            .accessibilityElement()
                            .accessibilityLabel(yes ? "Yes" : "No")
                    }
                }
                .frame(height: firstLine)
            } else {
                Text(Self.values(values, field: line.field, in: graph.snapshot, tagOf: graph.derived.tagOf))
                    .foregroundStyle(Ink.ink)
                    .tint(Ink.accentHover)
                    .fixedSize(horizontal: false, vertical: true)
            }
        case .time(let value):
            // The node's own time, read only, labelled as the field's Show setting says (`DateLabel`).
            Text(DateLabel.text(value, show: .init(graph.snapshot?.fields[line.field]?.dateShow)) ?? value)
                .foregroundStyle(Ink.muted)
                .fixedSize(horizontal: false, vertical: true)
        case .required:
            // The desktop's hint: the caption size, semibold, in the warning ink, its letters spaced 0.04 em.
            Text("Required")
                .font(Face.text(.caption, weight: .semibold))
                .tracking(0.5)
                .foregroundStyle(Ink.warn)
                .frame(height: firstLine)
                .accessibilityLabel("Required. One of this node’s tags requires this property.")
        }
    }

    /// Whether the field is a yes/no one, which the Mac draws as a checkbox.
    static func isYesNo(_ field: String, in snapshot: GraphSnapshot?) -> Bool {
        snapshot?.fields[field]?.type == "boolean"
    }

    /// A yes/no field's values as boxes, ticked for `true` as the Mac reads a value; nil for any other field.
    static func ticks(_ values: [String], field: String, in snapshot: GraphSnapshot?) -> [Bool]? {
        guard isYesNo(field, in: snapshot), !values.isEmpty else { return nil }
        return values.map { (snapshot?.nodes[$0]?.title ?? $0).lowercased() == "true" }
    }

    /// A field's values as the line draws them, a node's with its icon before it.
    static func values(_ values: [String], field: String, in snapshot: GraphSnapshot?, tagOf: [String: String]) -> AttributedString {
        var out = AttributedString()
        for (i, v) in values.enumerated() {
            if i > 0 { out += AttributedString(", ") }
            switch Self.shown(v, field: field, in: snapshot) {
            case .result(let text):
                var a = AttributedString(text)
                a.font = Face.text(.subheadline).monospacedDigit()
                out += a
            case .error(let token):
                var a = AttributedString(token)
                a.foregroundColor = Ink.danger
                out += a
            case .node(let title):
                // The node's icon before it, as before a link in a sentence; the value, a link in its target's look.
                if let icon = snapshot?.nodes[v]?.icon, !icon.isEmpty { out += RowText.iconMark(icon) }
                out += RowText.link(title, to: v, look: LinkLook.look(of: v, in: snapshot, tagOf: tagOf))
            case .text(let text):
                out += AttributedString(text)
            }
        }
        return out
    }

    /// A value as the line draws it.
    enum Shown: Equatable {
        /// A value that is a formula: its result, in the figures FormulaRest uses.
        case result(String)
        /// A value that is a formula in error: its token, in the danger ink.
        case error(String)
        /// A node: its title, a link to it.
        case node(String)
        /// Text, a number or a date, as the Mac wrote it; a property set by a formula comes as its value worked out.
        case text(String)
    }

    /// How a value draws (docs/plans/fx4-formulas-in-fields.md, 2.16): a value
    /// node that is a formula as FormulaRest draws its result, a Date value by its
    /// field's setting, any other node by its title, anything else as its text.
    static func shown(_ value: String, field: String? = nil, in snapshot: GraphSnapshot?) -> Shown {
        guard let node = snapshot?.nodes[value] else { return .text(value) }
        // A Date value reads as its field's Show setting says, in the phone's language (#1674).
        if let date = node.date, let label = DateLabel.text(date, show: .init(field.flatMap { snapshot?.fields[$0]?.dateShow }), locale: .current) {
            return .node(label)
        }
        guard let formula = node.formula else { return .node(node.title) }
        if let error = formula.error { return .error(error.token) }
        return .result(formula.value ?? "")
    }
}

