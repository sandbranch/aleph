import Foundation
import Testing
@testable import Aleph

// The lines under a page's title: "Also" the node's other names, and "Made in" its place (backlog #1776).

private func snapshot() throws -> GraphSnapshot {
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"","roots":{"home":"a","library":"a","calendar":"a","tags":"a","pinned":[]},
     "days":{},"tags":{},"fields":{},"nodes":{
      "a":{"title":"Ana","created":0,"updated":0,"aliases":["Anna","","A."],"madeAt":"p"},
      "b":{"title":"Plain","created":0,"updated":0},
      "c":{"title":"Lost","created":0,"updated":0,"madeAt":"gone"},
      "p":{"title":"Harbour","created":0,"updated":0}}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

@Test func otherNamesKeepTheirOrderAndLeaveOutEmptyOnes() throws {
    let s = try snapshot()
    let a = try #require(s.nodes["a"]), b = try #require(s.nodes["b"])
    #expect(PageLines.otherNames(of: a) == ["Anna", "A."])
    #expect(PageLines.otherNames(of: b).isEmpty)
}

@Test func theAlsoLineReadsAlsoThenTheNamesSeparatedByDots() {
    #expect(PageLines.alsoWords(["Anna", "A."]) == "Also  Anna  ·  A.")
    #expect(PageLines.alsoWords(["Anna"]) == "Also  Anna")
}

@Test func madeInNamesThePlaceWhenTheSnapshotHoldsIt() throws {
    let s = try snapshot()
    let a = try #require(s.nodes["a"]), b = try #require(s.nodes["b"]), c = try #require(s.nodes["c"])
    let place = try #require(PageLines.madeIn(a, in: s))
    #expect(place.id == "p" && place.name == "Harbour")
    #expect(PageLines.madeIn(b, in: s) == nil)
    #expect(PageLines.madeIn(c, in: s) == nil)
}

// A search node's page says what its search looks for, in the words the Mac
// writes into the snapshot (backlog #1826): the fixture's search node lists
// the nodes tagged task. Another node, or a search from a Mac that writes no
// words, shows no line.
@Test func aSearchNodesPageSaysWhatItLooksFor() throws {
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let fixture = try JSONDecoder().decode(GraphSnapshot.self, from: Data(contentsOf: root.appending(path: "shared/fixtures/snapshot.json")))
    let search = try #require(fixture.nodes.values.first { $0.title == "Open tasks" && $0.kind == "search" })
    #expect(PageLines.searchLine(of: search) == "Lists the nodes tagged #task.")
    let s = try snapshot()
    #expect(PageLines.searchLine(of: try #require(s.nodes["b"])) == nil)
    var bare = search
    bare.searchLine = nil
    #expect(PageLines.searchLine(of: bare) == nil)
}
