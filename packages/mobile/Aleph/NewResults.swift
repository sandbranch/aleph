import Foundation

/// A search node's results that were not among them when its last look ended
/// (docs/plans/new-since-you-looked.md, the phone's half; backlog #132). A look
/// is the time its page is on screen, or its row is open under another page. The phone keeps its own last look, per
/// node, in its defaults and outside the folder, as each computer does.
nonisolated enum NewResults {
    /// Past this many results nothing is kept and nothing is marked.
    static let most = 5000

    static func key(_ node: String) -> String { "aleph:search-seen:\(node)" }

    /// The results kept at the end of the node's last look, or nil when there was none.
    static func read(_ node: String, from defaults: UserDefaults = .standard) -> Set<String>? {
        defaults.stringArray(forKey: key(node)).map(Set.init)
    }

    /// Keeps the results as the page shows them. Written as they show, not when the page goes: a quit leaves no moment to write.
    static func keep(_ node: String, _ ids: [String], in defaults: UserDefaults = .standard) {
        if ids.count > most { defaults.removeObject(forKey: key(node)) } else { defaults.set(ids, forKey: key(node)) }
    }

    /// The results to mark: those not in `seen`. The first look (nil) marks nothing, and nor does a list past `most`.
    static func fresh(_ now: [String], seen: Set<String>?) -> Set<String> {
        guard let seen, now.count <= most else { return [] }
        return Set(now).subtracting(seen)
    }
}

/// The looks in progress on a page: its own, when it is a search node, and one
/// for each search node open as a row under it (backlog #1681). A look begins
/// as the page appears or the row opens, and ends as the page goes or the row
/// folds, a row a fold hides included. A look is keyed by the row it is on,
/// which is its path from the page (`VisibleRow.id`), and by "" for the page.
nonisolated struct Looks {
    /// A search node on screen and the results it shows now.
    struct Active: Equatable, Sendable {
        let node: String
        let results: [String]
    }

    private struct Look {
        let node: String
        /// The results when the node's last look ended, or nil on the first look.
        let seen: Set<String>?
    }

    private var looks: [String: Look] = [:]

    /// The page's key in `active`: the key `Outline.rows` gives the rows directly under the page as their `parent`.
    static let page = ""

    /// The searches on screen: the page's own when it is one, and each row open on a search node.
    static func active(page: String, in snapshot: GraphSnapshot, rows: [VisibleRow], open: Set<String>) -> [String: Active] {
        var out: [String: Active] = [:]
        if let node = snapshot.nodes[page], node.kind == "search" { out[Self.page] = Active(node: page, results: node.results ?? []) }
        // A drawn search is no search's look: it shows no results (`DrawnTemplate`).
        for row in rows where row.values == nil && row.cards == nil && !row.drawn && open.contains(row.id) {
            if let node = snapshot.nodes[row.node], node.kind == "search" { out[row.id] = Active(node: row.node, results: node.results ?? []) }
        }
        return out
    }

    /// Brings the looks in step with what is on screen: ends those whose search is gone, begins the others
    /// (reading each node's last look before anything is kept, and sharing it between two views of one node),
    /// and keeps every active node's results as they show, so a quit leaves them written.
    mutating func sync(_ active: [String: Active], in defaults: UserDefaults = .standard) {
        looks = looks.filter { active[$0.key] != nil }
        var begun: [String: Look] = [:]
        for (key, a) in active where looks[key] == nil {
            let seen: Set<String>?
            if let same = (Array(looks.values) + Array(begun.values)).first(where: { $0.node == a.node }) {
                seen = same.seen
            } else {
                seen = NewResults.read(a.node, from: defaults)
            }
            begun[key] = Look(node: a.node, seen: seen)
        }
        looks.merge(begun) { _, new in new }
        for a in active.values { NewResults.keep(a.node, a.results, in: defaults) }
    }

    /// The results to mark under each active search, by its key.
    func fresh(_ active: [String: Active]) -> [String: Set<String>] {
        var out: [String: Set<String>] = [:]
        for (key, a) in active {
            if let look = looks[key] { out[key] = NewResults.fresh(a.results, seen: look.seen) }
        }
        return out
    }
}
