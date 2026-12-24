import Foundation
import Testing
@testable import Aleph

// The Calendar's task counts (backlog #1780): the tasks directly under a row, done of all,
// as the desktop counts them. The desktop's rule is in `countTasks` and `batchChildFacts`.

private func node(_ title: String, task: String? = nil, rows: [String] = [], kind: String? = nil, results: [String]? = nil) -> SnapshotNode {
    SnapshotNode(
        title: title, runs: nil, kind: kind, note: nil, task: task, closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: rows.isEmpty ? nil : rows.map { Row(id: $0, clone: nil) }, results: results, orphan: nil
    )
}

@Test func aDayCountsTheTasksDirectlyUnderItAndHowManyAreDone() {
    let nodes = [
        "day": node("Day", rows: ["a", "b", "c", "plain"]),
        "a": node("A", task: "done"), "b": node("B", task: "todo"), "c": node("C", task: "todo"),
        "plain": node("Plain"),
    ]
    #expect(TaskCount.all(in: nodes)["day"] == TaskCount(done: 1, total: 3))
    #expect(TaskCount.all(in: nodes)["day"]?.label == "1/3")
}

@Test func aTaskDeeperDownCountsForItsOwnParentAlone() {
    let nodes = [
        "month": node("Month", rows: ["day"]),
        "day": node("Day", rows: ["plain"]),
        "plain": node("Plain", rows: ["t"]),
        "t": node("T", task: "todo"),
    ]
    let counts = TaskCount.all(in: nodes)
    #expect(counts["month"] == nil)
    #expect(counts["day"] == nil)
    #expect(counts["plain"] == TaskCount(done: 0, total: 1))
}

@Test func aRowWithNoTaskHasNoCountAndASearchCountsItsResults() {
    let nodes = [
        "p": node("P", rows: ["x"]), "x": node("X"),
        "s": node("S", kind: "search", results: ["t1", "t2"]),
        "t1": node("T1", task: "done"), "t2": node("T2", task: "done"),
    ]
    let counts = TaskCount.all(in: nodes)
    #expect(counts["p"] == nil)
    #expect(counts["s"] == TaskCount(done: 2, total: 2))
}
