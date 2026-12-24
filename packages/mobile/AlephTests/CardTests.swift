import CoreGraphics
import Foundation
import Testing
@testable import Aleph

// A Cards list on the phone (backlog #1773): the Mac's column rule, the size a picture decodes at, a card's
// field text, and the lines of cards the outline emits.

private let gardenReading = "f3000000-0000-4000-a000-000000000001"

private let fixture: GraphSnapshot = {
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let data = try! Data(contentsOf: root.appending(path: "shared/fixtures/snapshot.json"))
    return try! JSONDecoder().decode(GraphSnapshot.self, from: data)
}()

/// A snapshot of nodes `id: extra`, each titled by its id, with `p` the page.
private func snapshot(_ nodes: [String: String]) throws -> GraphSnapshot {
    let body = nodes.map { #""\#($0.key)":{"title":"\#($0.key)","created":0,"updated":0\#($0.value)}"# }.joined(separator: ",")
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"p","library":"p","calendar":"p","tags":"p","pinned":[]},"days":{},"tags":{},
     "fields":{"f":{"name":"Stage","type":"free","multi":false}},"nodes":{\(body)}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

private func rows(_ ids: [String]) -> String { ids.map { #"{"id":"\#($0)"}"# }.joined(separator: ",") }

@Test func theMacsRuleSetsTheColumns() {
    #expect(Cards.columns(width: 353) == 1)
    #expect(Cards.columns(width: 0) == 1)
    #expect(Cards.columns(width: -40) == 1)
    #expect(Cards.columns(width: .nan) == 1)
    // 232 a card with its gap, the last card needing no gap: 220 holds one, 452 holds two.
    #expect(Cards.columns(width: 451) == 1)
    #expect(Cards.columns(width: 452) == 2)
    #expect(Cards.columns(width: 684) == 3)
    #expect(Cards.columns(width: 683) == 2)
}

@Test func theCardsOfAListShareOneWidth() {
    // One column takes the line whole.
    #expect(Cards.width(ofLine: 353, columns: 1) == 353)
    // Two in 464 points leave 12 between them, 226 each; a last line of one card keeps the 226.
    #expect(Cards.width(ofLine: 464, columns: 2) == 226)
    #expect(Cards.width(ofLine: 684, columns: 3) == 220)
    // A line too narrow for its gaps, or no columns, gives no width below 0.
    #expect(Cards.width(ofLine: 10, columns: 3) == 0)
    #expect(Cards.width(ofLine: 100, columns: 0) == 100)
}

@Test func aPictureDecodesAtTheSizeItsBandNeeds() {
    let band = CGSize(width: 353, height: 198.5625)
    // A 4000 x 3000 photo fills a 16:9 band by its width, cropped: 353 / 4000 of its longer side, at 3x.
    #expect(Cards.decodedPixels(of: CGSize(width: 4000, height: 3000), band: band, scale: 3, fit: false) == 1059)
    // Shown whole, the band's height decides: 198.5625 / 3000.
    #expect(Cards.decodedPixels(of: CGSize(width: 4000, height: 3000), band: band, scale: 3, fit: true) == 795)
    // A tall picture fills by its width, so the decode runs along its height.
    #expect(Cards.decodedPixels(of: CGSize(width: 1000, height: 2000), band: band, scale: 2, fit: false) == 1412)
    // Never more than the picture's own pixels.
    #expect(Cards.decodedPixels(of: CGSize(width: 300, height: 200), band: band, scale: 3, fit: false) == 300)
    // A size it can't read.
    #expect(Cards.decodedPixels(of: .zero, band: band, scale: 3, fit: false) == 0)
    #expect(Cards.decodedPixels(of: CGSize(width: 10, height: 10), band: .zero, scale: 3, fit: true) == 0)
}

@Test @MainActor func aCardsFieldReadsAsASearchResultShowsIt() throws {
    let garden = try #require(fixture.nodes[gardenReading])
    let ids = try #require(garden.cards?.fields?["f3000000-0000-4000-a000-000000000002"])
    let pear = try #require(fixture.nodes["f3000000-0000-4000-a000-000000000002"])
    #expect(Cards.fields(of: pear, shown: ids, in: fixture) == [
        Cards.Field(field: ids[0], name: "rating", text: "4"),
        Cards.Field(field: ids[1], name: "company", text: "the pear book"),
    ])
    // A field the card holds no value in, and one the snapshot doesn't know, show nothing.
    let compost = try #require(fixture.nodes["f3000000-0000-4000-a000-000000000004"])
    #expect(Cards.fields(of: compost, shown: ids + ["nope"], in: fixture).map(\.text) == ["2"])
    #expect(Cards.fieldText("nope", of: compost, in: fixture) == nil)
}

@Test @MainActor func aFieldAlephSetsShowsItsTimeAndAYesNoShowsInWords() throws {
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"p","library":"p","calendar":"p","tags":"p","pinned":[]},"days":{},"tags":{},
     "fields":{"made":{"name":"Made","type":"date","multi":false,"setBy":"created","dateShow":"day"},
               "ok":{"name":"Ok","type":"boolean","multi":false},
               "gone":{"name":"Done on","type":"date","multi":false,"setBy":"done"}},
     "nodes":{"p":{"title":"p","created":1790766000000,"updated":0,"fields":[{"field":"ok","values":["true"]}]}}}
    """
    let s = try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
    let p = try #require(s.nodes["p"])
    #expect(Cards.fieldText("made", of: p, in: s) == DateLabel.text(FieldTable.stamp(1790766000000, zone: .current), show: .day))
    #expect(Cards.fieldText("ok", of: p, in: s) == "Yes")
    // Done on an open task gives nothing.
    #expect(Cards.fieldText("gone", of: p, in: s) == nil)
}

@Test func aCardsListSnapshotDecodesItsCards() throws {
    let cards = try #require(fixture.nodes[gardenReading]?.cards)
    #expect(cards.fit == true)
    #expect(cards.pictures?["f3000000-0000-4000-a000-000000000002"] == "assets/pear-tree.jpg")
    #expect(cards.pictures?.count == 2)
    let rating = try #require(fixture.fields.first { $0.value.name == "rating" }?.key)
    #expect(cards.fields?["f3000000-0000-4000-a000-000000000004"] == [rating])
}

@Test func aCardsListShowsItsRowsAsLinesOfCards() throws {
    let s = try snapshot(["p": #","rows":[{"id":"g"}]"#, "g": #","layout":"cards","rows":[\#(rows(["a", "b", "c"]))]"#,
                          "a": "", "b": "", "c": ""])
    let page = Outline.rows(of: "g", in: s, open: [], width: 353)
    #expect(page.map(\.node) == ["g", "g", "g"])
    #expect(page.allSatisfy { $0.cards?.count == 1 && $0.columns == 1 && $0.depth == 0 })
    #expect(page.flatMap { $0.cards ?? [] }.map(\.node) == ["a", "b", "c"])
    #expect(page.map(\.id) == ["/cards:0", "/cards:1", "/cards:2"])
    // A wide page holds two to a line, the last line short.
    let wide = Outline.rows(of: "g", in: s, open: [], width: 452)
    #expect(wide.map { $0.cards?.map(\.node) } == [["a", "b"], ["c"]])
    #expect(wide.allSatisfy { $0.columns == 2 })
    // Without a width the rows come as an outline's.
    #expect(Outline.rows(of: "g", in: s, open: []).map(\.node) == ["a", "b", "c"])
}

@Test func aCardsSearchShowsItsResultsAsCards() throws {
    let s = try snapshot(["p": #","rows":[{"id":"s"}]"#, "s": #","kind":"search","layout":"cards","results":["a","b"]"#, "a": "", "b": ""])
    let page = Outline.rows(of: "s", in: s, open: [], width: 353)
    #expect(page.flatMap { $0.cards ?? [] }.map(\.node) == ["a", "b"])
    #expect(page.allSatisfy { $0.list == "s" })
}

@Test func aCardWithRowsUnderItIsNeverWalked() throws {
    let s = try snapshot(["g": #","layout":"cards","rows":[\#(rows(["a"]))]"#, "a": #","rows":[\#(rows(["kid"]))]"#, "kid": ""])
    let key = "/0:a"
    let page = Outline.rows(of: "g", in: s, open: [key], width: 353)
    #expect(page.count == 1)
    #expect(page[0].cards?.map(\.id) == [key])
    #expect(page[0].cards?.first?.holds == nil)
    #expect(!page.contains { $0.node == "kid" })
}

@Test func aFilteredCardsListSaysWhichCardsHoldRows() throws {
    let filter = #","filter":{"matched":1,"total":2,"shown":{"g":["a","b"],"a":["kid"]}}"#
    let s = try snapshot(["g": #","layout":"cards"\#(filter),"rows":[\#(rows(["a", "b"]))]"#,
                          "a": #","rows":[\#(rows(["kid"]))]"#, "b": #","rows":[\#(rows(["kid"]))]"#, "kid": ""])
    let slots = Outline.rows(of: "g", in: s, open: [], width: 353).flatMap { $0.cards ?? [] }
    #expect(slots.map(\.holds) == [true, false])
}

@Test func anOpenedRowShowsACardsListUnderItAtADeeperWidth() throws {
    let s = try snapshot(["p": #","rows":[{"id":"x"}]"#, "x": #","rows":[{"id":"g"}]"#,
                          "g": #","layout":"cards","rows":[\#(rows(["a", "b"]))]"#, "a": "", "b": ""])
    let closed = Outline.rows(of: "p", in: s, open: [], width: 476)
    #expect(closed.map(\.node) == ["x"])
    let x = try #require(closed.first)
    // The list is a row of x, so its cards sit 24 points in, and 476 - 48 leaves one column where 476 would hold two.
    let opened = Outline.rows(of: "p", in: s, open: [x.id], width: 476)
    #expect(opened.map(\.node) == ["x", "g"])
    let g = try #require(opened.last)
    let gOpened = Outline.rows(of: "p", in: s, open: [x.id, g.id], width: 476)
    #expect(gOpened.dropFirst(2).compactMap(\.cards).flatMap { $0 }.map(\.node) == ["a", "b"])
    #expect(gOpened.dropFirst(2).allSatisfy { $0.depth == 2 && $0.columns == Cards.columns(width: 476 - 48) })
    #expect(gOpened.dropFirst(2).count == 2)
}

@Test func aCardLineIsNoLookOfItsSearch() throws {
    let s = try snapshot(["p": #","rows":[{"id":"s"}]"#, "s": #","kind":"search","layout":"cards","results":["a"]"#, "a": ""])
    let top = Outline.rows(of: "p", in: s, open: [], width: 353)
    let open = Set(top.map(\.id))
    let opened = Outline.rows(of: "p", in: s, open: open, width: 353)
    let line = try #require(opened.first { $0.cards != nil })
    // Its own row opened has the look; the line of cards under it never does.
    let active = Looks.active(page: "p", in: s, rows: opened, open: open.union([line.id]))
    #expect(active.keys.sorted() == ["/0:s"])
}
