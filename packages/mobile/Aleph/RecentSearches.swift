import Foundation
import Observation

/// Search's recent searches (backlog #1890), by the Mac's rule (`packages/desktop/src/lib/recent-searches.ts`):
/// a search counts once one of its results is opened; the last 50 are kept, newest first, and a search run again
/// moves to the top. They are the phone's own, kept per workspace in its settings and out of the workspace's
/// folder, as the Mac keeps its own. The phone adds a way to take them away: one by a swipe, all by Clear.
@Observable
final class RecentSearches {
    nonisolated static let limit = 50

    private let defaults: UserDefaults
    /// The settings key of the workspace shown, nil with none open.
    private var key: String?
    /// The workspace's recent searches, newest first.
    private(set) var list: [String] = []

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// Shows the recent searches of the workspace in `folder`, or none.
    func show(_ folder: URL?) {
        key = folder.map(Self.key)
        list = key.map { Self.read(defaults.array(forKey: $0)) } ?? []
    }

    /// Keeps `query` as the workspace's newest search.
    func remember(_ query: String) {
        save(Self.remembering(query, in: list))
    }

    /// Takes one search off the list.
    func forget(_ query: String) {
        save(list.filter { $0 != query })
    }

    func clear() {
        save([])
    }

    private func save(_ next: [String]) {
        guard let key, next != list else { return }
        list = next
        defaults.set(next, forKey: key)
    }

    /// The list once `query` is run again: trimmed, at the top, once, and the last `limit` kept. Nothing
    /// typed leaves it as it was.
    nonisolated static func remembering(_ query: String, in list: [String]) -> [String] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return list }
        return Array(([q] + list.filter { $0 != q }).prefix(limit))
    }

    /// What the settings hold, as a list: its strings with words in them, each once (the list's rows are known
    /// by their words), the first `limit`.
    nonisolated static func read(_ stored: [Any]?) -> [String] {
        var seen = Set<String>()
        let strings = (stored ?? []).compactMap { $0 as? String }.filter {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && seen.insert($0).inserted
        }
        return Array(strings.prefix(limit))
    }

    /// A workspace's key: its folder's path, with links resolved, so the folder picked again finds its searches.
    nonisolated static func key(_ folder: URL) -> String {
        "AlephRecentSearches:" + folder.standardizedFileURL.resolvingSymlinksInPath().path
    }
}
