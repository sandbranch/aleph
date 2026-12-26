import Foundation

/// A numbered list's numbers (backlog #145, docs/plans/numbered-rows.md): a list whose view has Numbers on
/// shows each row's place in what it shows, and the rows under those carry on from it, 2.1. Which lists show
/// numbers is the Mac's rule (`numberRule`, `packages/shared/src/number-rule.ts`): `NumberRuleTests` holds its cases.
nonisolated struct NumberRule: Equatable, Sendable {
    /// Under a numbered row, they carry on from its number.
    let inherit: Bool
    /// The list's own view numbers it: from 1 where nothing is carried on.
    let own: Bool
    /// The list stands in a document: its headings alone, counted among headings.
    let headings: Bool

    /// The document a list's rows stand in: a search node's results read as a paragraph each.
    struct Document: Equatable, Sendable {
        let search: Bool
    }

    /// The rule of the list under a node, or nil for a list that shows no number: one laid out as tabs or cards,
    /// or a search's results read as a document. A search node's results are numbered by its own view alone, and
    /// start at 1: they stand nowhere under the rows above.
    static func of(kind: String?, layout: String?, numbered: Bool, document: Document?) -> NumberRule? {
        if layout == "tabs" || layout == "cards" || document?.search == true { return nil }
        return NumberRule(inherit: kind != "search", own: numbered, headings: document != nil)
    }

    /// The document the rows under a node stand in: its own, when its view lays them out as one, else `inherited`.
    static func document(kind: String?, layout: String?, inherited: Document?) -> Document? {
        layout == "document" ? Document(search: kind == "search") : inherited
    }
}

/// A row's number as it draws: its text, and the characters its column holds, the widest number of its list, so 9
/// and 10 line up.
nonisolated struct RowNumber: Equatable, Sendable {
    let text: String
    let width: Int
}

extension Outline {
    /// A row as the numbers read it: the key it stands under (the page's is ""), the node whose rows it may
    /// hold, and whether it is a heading. `listed` marks a node of a formula's list, which takes no number.
    private struct Numbering {
        let id: String
        let parent: String
        let node: String
        let drawn: Bool
        let listed: Bool
        let heading: Bool
    }

    /// The outline's rows, each with its number, where a list numbers it.
    static func numbered(_ rows: [VisibleRow], page: String, in s: GraphSnapshot, heads: [String: GroupHeads.Heading]) -> [VisibleRow] {
        guard isNumbered(page: page, nodes: rows.map(\.node), in: s) else { return rows }
        let numbers = numbers(
            of: rows.filter { $0.cards == nil && $0.values == nil && !$0.relation }.map { row in
                Numbering(
                    id: row.id, parent: row.parent, node: row.node, drawn: row.drawn, listed: row.listed,
                    heading: s.nodes[row.node].map { !children(of: $0).isEmpty } == true || (row.drawn && row.holds == true)
                )
            },
            page: page, in: s, heads: heads
        )
        return rows.map { row in
            var row = row
            row.number = numbers[row.id]
            return row
        }
    }

    /// The same for a page read as a document: its headings alone take one.
    static func numbered(_ rows: [DocumentRow], page: String, in s: GraphSnapshot, heads: [String: GroupHeads.Heading]) -> [DocumentRow] {
        guard isNumbered(page: page, nodes: rows.map(\.node), in: s) else { return rows }
        let numbers = numbers(
            of: rows.map {
                Numbering(id: $0.id, parent: $0.parent, node: $0.node, drawn: $0.drawn, listed: $0.listed, heading: $0.heading != nil)
            },
            page: page, in: s, heads: heads
        )
        return rows.map { row in
            var row = row
            row.number = numbers[row.id]
            return row
        }
    }

    /// Whether any list a page shows has Numbers on: with none, there is nothing to work out.
    private static func isNumbered(page: String, nodes: [String], in s: GraphSnapshot) -> Bool {
        s.nodes[page]?.view?.numbered == true || nodes.contains { s.nodes[$0]?.view?.numbered == true }
    }

    /// Each numbered row's number, by its id. The rows come in the page's order, so a row stands before the rows
    /// under it. A list counts its rows again from 1 under each group's heading.
    private static func numbers(
        of rows: [Numbering], page: String, in s: GraphSnapshot, heads: [String: GroupHeads.Heading]
    ) -> [String: RowNumber] {
        // A list's length, which sets how wide its numbers can be.
        var length: [String: Int] = [:]
        for row in rows where !row.listed { length[row.parent, default: 0] += 1 }
        var byID: [String: Numbering] = [:]
        var documents: [String: NumberRule.Document?] = [:]
        var rules: [String: NumberRule?] = [:]
        var places: [String: Int] = [:]
        var out: [String: RowNumber] = [:]

        /// The node a list is under, read as its copy when the day draws it from its Template.
        func owner(_ key: String) -> SnapshotNode? {
            guard let row = byID[key] else { return s.nodes[page] }
            return s.nodes[row.node].map { row.drawn ? DrawnTemplate.asCopy($0) : $0 }
        }

        for row in rows {
            byID[row.id] = row
            let list = row.parent
            if rules[list] == nil {
                let node = owner(list)
                let above = byID[list].flatMap { documents[$0.parent] ?? nil }
                let document = NumberRule.document(kind: node?.kind, layout: node?.layout, inherited: above)
                documents[list] = .some(document)
                rules[list] = .some(NumberRule.of(kind: node?.kind, layout: node?.layout, numbered: node?.view?.numbered == true, document: document))
            }
            if heads[row.id] != nil { places[list] = 0 }
            guard !row.listed, let rule = rules[list] ?? nil, !rule.headings || row.heading else { continue }
            places[list, default: 0] += 1
            let under = rule.inherit ? out[list]?.text : nil
            guard under != nil || rule.own, let place = places[list] else { continue }
            let digits = String(length[list] ?? 1).count
            out[row.id] = RowNumber(
                text: under.map { "\($0).\(place)" } ?? String(place),
                width: (under.map { $0.count + 1 } ?? 0) + digits
            )
        }
        return out
    }
}
