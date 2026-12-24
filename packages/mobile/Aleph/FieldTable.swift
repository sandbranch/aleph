import Foundation

/// A node's fields as the Mac's Properties table lists them (backlog #1774,
/// docs/formats/snapshot-and-captures.md): the fields its tags give it, a
/// Calendar level's tag first, each field once where it first comes, then the
/// fields it holds that no tag gives. A field shows its values, and a field Aleph
/// fills in shows its time, worked out from the node's own times. An empty field
/// a tag requires shows "Required". Any other empty field, and one × took off,
/// show nothing, as the Mac leaves them out of its table (`fieldPlace` and
/// `fieldHasValue`, the desktop's `lib/property-tray.ts`).
nonisolated enum FieldTable {
    /// What a field's line shows beside its name.
    enum Cell: Equatable, Sendable {
        /// What the field holds: each value a node's id, or its text.
        case values([String])
        /// A time Aleph fills in, as a Date value string in the phone's zone, `2026-10-08T14:00`.
        case time(String)
        /// Nothing yet, and one of the node's tags requires it.
        case required
    }

    struct Line: Equatable, Sendable {
        let field: String
        let cell: Cell
    }

    /// The node's lines, in the Mac's order.
    static func lines(of node: SnapshotNode, in s: GraphSnapshot, zone: TimeZone = .current) -> [Line] {
        var order: [String] = []
        var seen: Set<String> = []
        var required: Set<String> = []
        for tag in (node.implied ?? []) + (node.tags ?? []) {
            for f in s.tags[tag]?.fields ?? [] {
                if seen.insert(f.field).inserted { order.append(f.field) }
                if f.required == true { required.insert(f.field) }
            }
        }
        var held: [String: [String]] = [:]
        for f in node.fields ?? [] {
            held[f.field, default: []] += f.values
            if seen.insert(f.field).inserted { order.append(f.field) }
        }
        let hidden = Set(node.hidden ?? [])
        return order.compactMap { field in
            let values = held[field] ?? []
            // A field × took off holds no row of its own, so it shows nowhere until it has a value.
            if values.isEmpty, hidden.contains(field) { return nil }
            // Aleph's time stands in for anything the field held before a variable set it, as on the Mac.
            if let setBy = s.fields[field]?.setBy {
                return time(setBy, of: node, zone: zone).map { Line(field: field, cell: .time($0)) }
            }
            if !values.isEmpty { return Line(field: field, cell: .values(values)) }
            return required.contains(field) ? Line(field: field, cell: .required) : nil
        }
    }

    /// What a variable gives the node, as a Date value string; nil when it gives nothing
    /// (Task done on an open task), or for a variable this phone doesn't know.
    static func time(_ setBy: String, of node: SnapshotNode, zone: TimeZone) -> String? {
        switch setBy {
        case "created": return stamp(node.created, zone: zone)
        case "edited": return stamp(node.updated, zone: zone)
        case "done": return node.closedAt.map { stamp($0, zone: zone) }
        default: return nil
        }
    }

    /// A moment in ms as a Date value string to the minute, in `zone`.
    static func stamp(_ ms: Double, zone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let d = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: Date(timeIntervalSince1970: ms / 1000))
        return String(format: "%04d-%02d-%02dT%02d:%02d", d.year ?? 0, d.month ?? 1, d.day ?? 1, d.hour ?? 0, d.minute ?? 0)
    }
}
