import Foundation

/// How many of the tasks directly under a row are done, "2/5", as the Mac draws it
/// after the row's text (backlog #1780). A row counts its own list once, whatever
/// the depth of what sits under its rows, and a row with no task has no count.
nonisolated struct TaskCount: Sendable, Equatable {
    let done: Int
    let total: Int

    /// The label after the text, `2/5`.
    var label: String { "\(done)/\(total)" }

    /// The count of each node whose list holds a task, by its id. Worked out once a read, with the rest of `Derived`.
    static func all(in nodes: [String: SnapshotNode]) -> [String: TaskCount] {
        var out: [String: TaskCount] = [:]
        for (id, node) in nodes {
            var done = 0
            var total = 0
            for row in Outline.children(of: node) {
                guard let task = nodes[row.id]?.task else { continue }
                total += 1
                if task == "done" { done += 1 }
            }
            if total > 0 { out[id] = TaskCount(done: done, total: total) }
        }
        return out
    }
}
