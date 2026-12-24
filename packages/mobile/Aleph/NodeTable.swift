import Foundation

/// Every node of a snapshot by a number, and each node's parents by number (backlog #1812), the lists that hide
/// it among them (#1819). A heavy workspace has 400,000 nodes, and a map from each id to a list of ids costs a
/// list and a string's reference for every row: the parents' lists alone held 44 MB, built twice, once for a
/// page's paths and once for its relations.
/// Here a node's parents are a stretch of one array of numbers, and `ids` turns a number back into its id.
/// Built once a read, in `Derived.of`; the search's paths and the relations read the same table.
nonisolated struct NodeTable: Sendable {
    /// Each node's id, by its number.
    let ids: [String]
    /// Each node's number, by its id.
    private let numbers: [String: Int32]
    /// Node `n`'s parents are `parentList[parentStart[n] ..< parentStart[n + 1]]`: the nodes whose rows hold
    /// it, search nodes aside, once for each row, in the order the snapshot's nodes come. A list's `hiddenRows`
    /// (done tasks its view hides) count as its rows here: the list is their place, though it never draws them
    /// (backlog #1819).
    private let parentStart: [Int32]
    private let parentList: [Int32]

    static let empty = NodeTable(ids: [], numbers: [:], parentStart: [0], parentList: [])

    private init(ids: [String], numbers: [String: Int32], parentStart: [Int32], parentList: [Int32]) {
        self.ids = ids
        self.numbers = numbers
        self.parentStart = parentStart
        self.parentList = parentList
    }

    init(_ s: GraphSnapshot) {
        let n = s.nodes.count
        var ids: [String] = []
        ids.reserveCapacity(n)
        var numbers = [String: Int32](minimumCapacity: n)
        for id in s.nodes.keys {
            numbers[id] = Int32(ids.count)
            ids.append(id)
        }
        // Each node's count of parents, then each parent in its place: two walks, and no list a node.
        var start = [Int32](repeating: 0, count: n + 1)
        for (_, node) in s.nodes where node.kind != "search" {
            for row in node.rows ?? [] {
                if let child = numbers[row.id] { start[Int(child) + 1] += 1 }
            }
            for row in node.hiddenRows ?? [] {
                if let child = numbers[row] { start[Int(child) + 1] += 1 }
            }
        }
        for i in 0..<n { start[i + 1] += start[i] }
        var next = start
        var list = [Int32](repeating: 0, count: Int(start[n]))
        func place(_ child: Int32?, under parent: Int) {
            guard let child else { return }
            list[Int(next[Int(child)])] = Int32(parent)
            next[Int(child)] += 1
        }
        for (parent, (_, node)) in s.nodes.enumerated() where node.kind != "search" {
            for row in node.rows ?? [] { place(numbers[row.id], under: parent) }
            for row in node.hiddenRows ?? [] { place(numbers[row], under: parent) }
        }
        self.init(ids: ids, numbers: numbers, parentStart: start, parentList: list)
    }

    var count: Int { ids.count }

    /// The node's number, or nil for an id the snapshot doesn't hold.
    func number(of id: String) -> Int32? { numbers[id] }

    /// The node's parents, by number.
    func parents(of n: Int32) -> ArraySlice<Int32> {
        parentList[Int(parentStart[Int(n)])..<Int(parentStart[Int(n) + 1])]
    }

    /// The node's parents, by id, or nil when no row holds it: what a map of each node's parents gave.
    func parents(of id: String) -> [String]? {
        guard let n = numbers[id] else { return nil }
        let found = parents(of: n)
        return found.isEmpty ? nil : found.map { ids[Int($0)] }
    }

    /// Whether a row holds the node, a hidden one included.
    func hasParents(_ id: String) -> Bool {
        guard let n = numbers[id] else { return false }
        return parentStart[Int(n)] < parentStart[Int(n) + 1]
    }
}
