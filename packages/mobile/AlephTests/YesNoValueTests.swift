import Foundation
import Testing
@testable import Aleph

// A yes/no field's value as a read-only task box (backlog #1782): ticked for `true`,
// as the desktop's value cell reads it.

private func node(_ title: String) -> SnapshotNode {
    SnapshotNode(
        title: title, runs: nil, kind: nil, note: nil, task: nil, closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: nil, results: nil, orphan: nil
    )
}

private let snapshot = GraphSnapshot(
    version: 1, writtenAt: 0, orgSha256: "", resultsSha256: "",
    roots: Roots(home: "h", library: "l", calendar: "c", tags: "t", pinned: []),
    days: [:], tags: [:],
    fields: [
        "read": Field(name: "Read", type: "boolean", multi: false),
        "pages": Field(name: "Pages", type: "number", multi: false),
    ],
    nodes: ["yes": node("true"), "no": node("false"), "n": node("300")]
)

@Test func aYesNoValueReadsAsTickedForTrueAndEmptyForFalse() {
    #expect(FieldsView.ticks(["yes"], field: "read", in: snapshot) == [true])
    #expect(FieldsView.ticks(["no"], field: "read", in: snapshot) == [false])
    #expect(FieldsView.ticks(["yes", "no"], field: "read", in: snapshot) == [true, false])
}

@Test func aValueWithNoNodeReadsAsItsText() {
    #expect(FieldsView.ticks(["TRUE"], field: "read", in: snapshot) == [true])
    #expect(FieldsView.ticks(["maybe"], field: "read", in: snapshot) == [false])
}

@Test func anotherKindOfFieldDrawsNoBox() {
    #expect(FieldsView.ticks(["n"], field: "pages", in: snapshot) == nil)
    #expect(FieldsView.ticks(["yes"], field: "unknown", in: snapshot) == nil)
}
