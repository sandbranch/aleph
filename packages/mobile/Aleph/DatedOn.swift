import Foundation

/// The nodes a field dates on a Calendar day, as the Mac's References lists them
/// under "Appears as" the field (backlog #1800; the desktop's `holders.ts`, with
/// `DATE_VALUES_COVERING_DAY_SQL` in `date-values.ts`).
///
/// A node counts on a day when a Date field it holds has a value the day falls in:
/// a day or a moment on it, or a range whose first day is on or before it and whose
/// last day is on or after it. The value is the text the Mac's index keeps for it.
/// A Date value's own block gives its value string (`date`), and any other node gives
/// its text, so a value naming a Calendar day reads `2026-10-20 Tuesday` and counts
/// on that day. A value with no node is its own text, which counts when it starts
/// with a day. A field Aleph fills in from the node's times counts for nothing, since
/// the Mac reads none of what it held before. A holder with no row of its own is left
/// out, as the Mac leaves it out. A done task counts as any other node.
nonisolated struct DatedIndex: Sendable {
    /// A Date value the index holds: its holder, its field's name, the holder's last
    /// edit, and the first and last day it covers.
    struct Entry: Sendable, Equatable {
        let holder: String
        let name: String
        let updated: Double
        let first: String
        let last: String
    }

    /// The values whose first day is their last, by that day.
    private(set) var byDay: [String: [Entry]] = [:]
    /// The values that run over more than one day, read against each day asked for.
    private(set) var ranges: [Entry] = []

    static let empty = DatedIndex()

    private init() {}

    /// The Date values of every node the snapshot lists, read once a snapshot.
    init(_ s: GraphSnapshot) {
        // A node a field names that no row holds lives in its field alone: the Mac lists none as a holder. A done
        // task a list hides is still placed there (#1819).
        var inRows: Set<String> = []
        var named: Set<String> = []
        for node in s.nodes.values {
            for row in node.rows ?? [] { inRows.insert(row.id) }
            inRows.formUnion(node.hiddenRows ?? [])
            for field in node.fields ?? [] { named.formUnion(field.values) }
        }
        for (id, node) in s.nodes where inRows.contains(id) || !named.contains(id) {
            for field in node.fields ?? [] where Self.reads(field.field, in: s) {
                let name = s.fields[field.field]?.name ?? field.field
                for value in field.values {
                    guard let span = Self.span(of: Self.text(of: value, in: s)) else { continue }
                    let entry = Entry(holder: id, name: name, updated: node.updated, first: span.first, last: span.last)
                    if span.first == span.last {
                        byDay[span.first, default: []].append(entry)
                    } else {
                        ranges.append(entry)
                    }
                }
            }
        }
    }

    /// The day's groups: a group a field's name, in the names' code-point order, as
    /// the Mac's database orders them. Inside a group, the latest edit comes first,
    /// then the holder's id. A node holding two values of one field on the day is
    /// listed once in its group.
    func groups(on day: String) -> [DatedGroup] {
        let covering = ranges.filter { !Self.precedes(day, $0.first) && !Self.precedes($0.last, day) }
        let entries = ((byDay[day] ?? []) + covering).sorted { a, b in
            if a.name != b.name { return Self.precedes(a.name, b.name) }
            if a.updated != b.updated { return a.updated > b.updated }
            return a.holder < b.holder
        }
        var groups: [DatedGroup] = []
        var listed: Set<String> = []
        for entry in entries {
            if groups.last?.name != entry.name {
                groups.append(DatedGroup(name: entry.name, holders: []))
                listed = []
            }
            if listed.insert(entry.holder).inserted { groups[groups.count - 1].holders.append(entry.holder) }
        }
        return groups
    }

    /// Whether the Mac reads the field's values as dates: a Date field a person fills in.
    static func reads(_ field: String, in s: GraphSnapshot) -> Bool {
        guard let definition = s.fields[field] else { return false }
        return definition.type == "date" && definition.setBy == nil
    }

    /// A value as the Mac's index keeps its text: a Date value's own block by its value
    /// string, any other node by its text, and a value with no node as it is.
    static func text(of value: String, in s: GraphSnapshot) -> String {
        guard let node = s.nodes[value] else { return value }
        return node.date ?? node.title
    }

    /// The first and last day a value covers, as the Mac reads them: a value starting
    /// with a day (`2026-10-08`, `2026-10-08T14:00`) covers that day, and a range
    /// (two joined by `/`) runs from its first ten characters to the ten after the
    /// `/`. Nil for text that starts with no day.
    static func span(of value: String) -> (first: String, last: String)? {
        let scalars = Array(value.unicodeScalars.prefix(10))
        guard scalars.count == 10 else { return nil }
        for (i, c) in scalars.enumerated() {
            let fits = i == 4 || i == 7 ? c == "-" : ("0"..."9").contains(c)
            if !fits { return nil }
        }
        let first = String(String.UnicodeScalarView(scalars))
        guard let slash = value.unicodeScalars.firstIndex(of: "/") else { return (first, first) }
        let rest = value.unicodeScalars[value.unicodeScalars.index(after: slash)...]
        return (first, String(String.UnicodeScalarView(rest.prefix(10))))
    }

    /// Whether `a` sorts before `b` by code point, as SQLite compares text.
    static func precedes(_ a: String, _ b: String) -> Bool {
        a.unicodeScalars.lexicographicallyPrecedes(b.unicodeScalars)
    }

    /// A group's heading, the Mac's words: "Appears as Due Date" for the field `due_date`.
    static func heading(_ name: String) -> String {
        "Appears as " + fieldLabel(name)
    }

    /// A field's name as the Mac's References heads it (`formatPropertyName`): dashes
    /// and underscores read as spaces, the spaces closed up, each word capitalised.
    static func fieldLabel(_ name: String) -> String {
        let spaced = name
            .replacingOccurrences(of: "[-_]+", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return spaced
            .split(separator: " ", omittingEmptySubsequences: false)
            .map { $0.prefix(1).uppercased() + $0.dropFirst() }
            .joined(separator: " ")
    }
}

/// A group of a day's page: the nodes one field dates on the day, under the field's name.
nonisolated struct DatedGroup: Sendable, Equatable {
    let name: String
    var holders: [String]
}
