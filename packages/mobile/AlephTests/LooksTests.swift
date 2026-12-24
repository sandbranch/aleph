import Foundation
import Testing
@testable import Aleph

// A search node opened as a row marks its new results (docs/plans/new-since-you-looked.md,
// the phone's half; backlog #1681), by the same rule as its own page.

private func defaults(_ name: String) -> UserDefaults {
    let d = UserDefaults(suiteName: "aleph.tests.looks.\(name)")!
    d.removePersistentDomain(forName: "aleph.tests.looks.\(name)")
    return d
}

/// A page `p` with a search node `s` as its row, and a plain node `x`. `results` are the search's.
private func snapshot(results: [String]) throws -> GraphSnapshot {
    func node(_ id: String, _ extra: String = "") -> String { #""\#(id)":{"title":"\#(id)","created":0,"updated":0\#(extra)}"# }
    let list = results.map { "\"\($0)\"" }.joined(separator: ",")
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"p","library":"p","calendar":"p","tags":"p","pinned":[]},"days":{},"tags":{},"fields":{},
     "nodes":{\(node("p", #","rows":[{"id":"s"},{"id":"x"}]"#)),\(node("s", #","kind":"search","results":[\#(list)]"#)),\(node("x")),
              \(results.map { node($0) }.joined(separator: ","))}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

private func state(_ s: GraphSnapshot, open: Set<String>) -> (rows: [VisibleRow], active: [String: Looks.Active]) {
    let rows = Outline.rows(of: "p", in: s, open: open)
    return (rows, Looks.active(page: "p", in: s, rows: rows, open: open))
}

@Test func aSearchRowsResultsKnowTheRowTheyAreUnder() throws {
    let s = try snapshot(results: ["a", "b"])
    let closed = Outline.rows(of: "p", in: s, open: [])
    #expect(closed.map(\.parent) == ["", ""])
    let row = try #require(closed.first { $0.node == "s" })
    let opened = Outline.rows(of: "p", in: s, open: [row.id])
    #expect(opened.filter { $0.node == "a" || $0.node == "b" }.map(\.parent) == [row.id, row.id])
}

@Test func onlyAnOpenSearchRowHasALook() throws {
    let s = try snapshot(results: ["a", "b"])
    let row = try #require(Outline.rows(of: "p", in: s, open: []).first { $0.node == "s" })
    #expect(state(s, open: []).active.isEmpty)
    // A plain row open is no look either.
    let plain = try #require(Outline.rows(of: "p", in: s, open: []).first { $0.node == "x" })
    #expect(state(s, open: [plain.id]).active.isEmpty)
    #expect(state(s, open: [row.id]).active == [row.id: Looks.Active(node: "s", results: ["a", "b"])])
}

@Test func aRowOpenedAfterResultsJoinedMarksThemAndFoldingEndsTheLook() throws {
    let d = defaults("row")
    var looks = Looks()
    let before = try snapshot(results: ["a", "b"])
    let row = try #require(Outline.rows(of: "p", in: before, open: []).first { $0.node == "s" })

    // The first look marks nothing.
    var now = state(before, open: [row.id])
    looks.sync(now.active, in: d)
    #expect(looks.fresh(now.active)[row.id] == [])
    // Folding the row ends the look; its results stay kept.
    looks.sync(state(before, open: []).active, in: d)
    #expect(NewResults.read("s", from: d) == ["a", "b"])

    // A result joined while the row was folded: opening it marks that one.
    let after = try snapshot(results: ["a", "b", "c"])
    now = state(after, open: [row.id])
    looks.sync(now.active, in: d)
    #expect(looks.fresh(now.active)[row.id] == ["c"])
    // One that joins while it is open is marked as it arrives.
    let later = try snapshot(results: ["a", "b", "c", "e"])
    now = state(later, open: [row.id])
    looks.sync(now.active, in: d)
    #expect(looks.fresh(now.active)[row.id] == ["c", "e"])

    // Folded and opened again: the last look ended with all four.
    looks.sync([:], in: d)
    looks.sync(now.active, in: d)
    #expect(looks.fresh(now.active)[row.id] == [])
}

@Test func theSearchNodesOwnPageIsALookOnItsOwnKey() throws {
    let d = defaults("page")
    let s = try snapshot(results: ["a", "b"])
    // The page is the search node itself, as `s` opened on its own page.
    let rows = Outline.rows(of: "s", in: s, open: [])
    let active = Looks.active(page: "s", in: s, rows: rows, open: [])
    #expect(active == [Looks.page: Looks.Active(node: "s", results: ["a", "b"])])
    NewResults.keep("s", ["a"], in: d)
    var looks = Looks()
    looks.sync(active, in: d)
    #expect(looks.fresh(active)[Looks.page] == ["b"])
    #expect(rows.allSatisfy { $0.parent == Looks.page })
}

@Test func twoViewsOfOneSearchShareTheLastLook() throws {
    let d = defaults("shared")
    NewResults.keep("s", ["a"], in: d)
    var looks = Looks()
    let both: [String: Looks.Active] = ["/0:s": .init(node: "s", results: ["a", "b"]), "/1:s": .init(node: "s", results: ["a", "b"])]
    looks.sync(both, in: d)
    // Neither view's start overwrites the other's last look.
    #expect(looks.fresh(both) == ["/0:s": ["b"], "/1:s": ["b"]])
}
