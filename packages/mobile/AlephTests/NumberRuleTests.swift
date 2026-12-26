import Foundation
import Testing
@testable import Aleph

// A numbered list's numbers (backlog #145, docs/plans/numbered-rows.md): the Mac's cases
// (`packages/desktop/src/lib/row-number.test.ts`) over the phone's rows. The Mac's long lists held in part
// have no case here: the phone lists a list whole.

private let outline = NumberRule.Document(search: false)

@Test func aListNumbersByItsOwnViewOrCarriesOnASearchsResultsOnlyByItsOwnAndNoneAsTabsCardsOrASearchReadAsADocument() {
    func rule(_ kind: String? = nil, _ layout: String? = nil, numbered: Bool = false, _ document: NumberRule.Document? = nil) -> NumberRule? {
        NumberRule.of(kind: kind, layout: layout, numbered: numbered, document: document)
    }
    #expect(rule() == NumberRule(inherit: true, own: false, headings: false))
    #expect(rule(numbered: true) == NumberRule(inherit: true, own: true, headings: false))
    #expect(rule("search", numbered: true) == NumberRule(inherit: false, own: true, headings: false))
    #expect(rule("search") == NumberRule(inherit: false, own: false, headings: false))
    #expect(rule(nil, "tabs", numbered: true) == nil)
    #expect(rule(nil, "cards", numbered: true) == nil)
    #expect(rule(numbered: true, outline) == NumberRule(inherit: true, own: true, headings: true))
    #expect(rule("search", numbered: true, NumberRule.Document(search: true)) == nil)
}

/// An invented trip, `page` listing what `top` names, and the nodes under them.
private func trip(_ nodes: [String: String]) throws -> GraphSnapshot {
    let all = nodes.map { #""\#($0.key)":{"title":"\#($0.key)","created":1,"updated":1\#($0.value)}"# }.joined(separator: ",")
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"page","library":"lib","calendar":"cal","tags":"tags","pinned":[]},"days":{},"tags":{},
     "fields":{"when":{"name":"When","type":"free","multi":false}},"nodes":{\(all)}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

private let numberedOn = #","view":{"numbered":true}"#

private func rows(_ ids: [String]) -> String {
    #","rows":[\#(ids.map { #"{"id":"\#($0)"}"# }.joined(separator: ","))]"#
}

/// The page's rows, every one opened, as `node: number` in the page's order.
private func numbers(_ s: GraphSnapshot, heads: [String: GroupHeads.Heading]? = nil) -> [String] {
    var open: Set<String> = []
    for _ in 0..<4 { open.formUnion(Outline.rows(of: "page", in: s, open: open).map(\.id)) }
    let walked = Outline.rows(of: "page", in: s, open: open)
    let heads = heads ?? GroupHeads.headings(of: GroupHeads.entries(of: walked), in: s, own: [])
    return Outline.numbered(walked, page: "page", in: s, heads: heads).map { "\($0.node): \($0.number?.text ?? "-")" }
}

@Test func theRowsUnderANumberedRowCarryOnFromIt() throws {
    let s = try trip([
        "page": numberedOn + rows(["pack", "food", "keys"]), "pack": "", "food": rows(["bread", "oranges"]),
        "bread": "", "oranges": rows(["peel"]), "peel": "", "keys": "",
    ])
    #expect(numbers(s) == ["pack: 1", "food: 2", "bread: 2.1", "oranges: 2.2", "peel: 2.2.1", "keys: 3"])
}

@Test func aRowWithAViewOfItsOwnStartsAtOneUnderAnUnnumberedListAndCarriesOnUnderANumberedOne() throws {
    let under = try trip(["page": rows(["food"]), "food": numberedOn + rows(["bread", "oranges"]), "bread": "", "oranges": ""])
    #expect(numbers(under) == ["food: -", "bread: 1", "oranges: 2"])
    let both = try trip(["page": numberedOn + rows(["food"]), "food": numberedOn + rows(["bread"]), "bread": ""])
    #expect(numbers(both) == ["food: 1", "bread: 1.1"])
}

@Test func aSearchsResultsAreNumberedByItsOwnViewAloneAndStartAtOne() throws {
    let s = try trip([
        "page": numberedOn + rows(["found"]), "found": #","kind":"search","results":["a","b"]"#, "a": rows(["c"]), "b": "", "c": "",
    ])
    // The search carries its number; what it finds takes none, nor the rows under a result.
    #expect(numbers(s) == ["found: 1", "a: -", "c: -", "b: -"])
    let own = try trip([
        "page": rows(["found"]), "found": #","kind":"search","results":["a","b"]"# + numberedOn, "a": rows(["c"]), "b": "", "c": "",
    ])
    #expect(numbers(own) == ["found: -", "a: 1", "c: 1.1", "b: 2"])
}

@Test func tabsAndCardsShowNoneAndTheRowsUnderThemStartAfresh() throws {
    let s = try trip(["page": numberedOn + rows(["tabbed"]), "tabbed": #","layout":"tabs""# + rows(["a"]), "a": ""])
    #expect(numbers(s) == ["tabbed: 1", "a: -"])
}

@Test func eachGroupsRowsAreCountedAgainFromOne() throws {
    let s = try trip([
        "page": #","view":{"numbered":true,"group":"when"}"# + rows(["a", "b", "c"]),
        "a": #","fields":[{"field":"when","values":["now"]}]"#,
        "b": #","fields":[{"field":"when","values":["now"]}]"#,
        "c": #","fields":[{"field":"when","values":["later"]}]"#,
    ])
    #expect(numbers(s) == ["a: 1", "b: 2", "c: 1"])
}

@Test func nineAndTenShareOneColumn() throws {
    let ids = (1...10).map { "r\($0)" }
    var nodes = Dictionary(uniqueKeysWithValues: ids.map { ($0, "") })
    nodes["page"] = numberedOn + rows(ids)
    nodes["r10"] = rows(["under"])
    nodes["under"] = ""
    let s = try trip(nodes)
    let top = Outline.rows(of: "page", in: s, open: [])
    let tenth = try #require(top.last).id
    let shown = Outline.numbered(Outline.rows(of: "page", in: s, open: [tenth]), page: "page", in: s, heads: [:])
    #expect(shown.prefix(10).allSatisfy { $0.number?.width == 2 })
    #expect(shown.last?.number == RowNumber(text: "10.1", width: 4))
}

@Test func aFormulasListTakesNoNumber() throws {
    let s = try trip([
        "page": numberedOn + rows(["sum"]), "sum": #","kind":"formula","results":["x"]"# + rows(["typed"]), "typed": "", "x": "",
    ])
    #expect(numbers(s) == ["sum: 1", "typed: 1.1", "x: -"])
}

@Test func aDocumentNumbersItsHeadingsAloneAmongHeadingsAndCarriesThemOn() throws {
    let s = try trip([
        "page": #","layout":"document""# + numberedOn + rows(["intro", "first", "between", "second"]),
        "intro": "", "first": rows(["line", "inner"]), "line": "", "inner": rows(["deep"]), "deep": "",
        "between": "", "second": rows(["end"]), "end": "",
    ])
    let document = Outline.document(of: "page", in: s)
    let shown = Outline.numbered(document, page: "page", in: s, heads: [:])
    #expect(shown.map { "\($0.node): \($0.number?.text ?? "-")" } == [
        "intro: -", "first: 1", "line: -", "inner: 1.1", "deep: -", "between: -", "second: 2", "end: -",
    ])
}

@Test func aDocumentCountsItsHeadingsAgainUnderAGroupsHead() throws {
    let s = try trip([
        "page": #","layout":"document","view":{"numbered":true,"group":"when"}"# + rows(["a", "p", "b"]),
        "a": #","fields":[{"field":"when","values":["now"]}]"# + rows(["x"]), "x": "",
        "p": #","fields":[{"field":"when","values":["later"]}]"#,
        "b": #","fields":[{"field":"when","values":["later"]}]"# + rows(["y"]), "y": "",
    ])
    let document = Outline.document(of: "page", in: s)
    let entries = document.map { GroupHeads.Entry(id: $0.id, node: $0.node, parent: $0.parent, list: $0.list) }
    let shown = Outline.numbered(document, page: "page", in: s, heads: GroupHeads.headings(of: entries, in: s, own: []))
    #expect(shown.compactMap(\.number?.text) == ["1", "1"])
}

@Test func aSearchReadAsADocumentTakesNone() throws {
    let s = try trip([
        "page": #","kind":"search","layout":"document","results":["a"]"# + numberedOn, "a": rows(["b"]), "b": "",
    ])
    let shown = Outline.numbered(Outline.document(of: "page", in: s), page: "page", in: s, heads: [:])
    #expect(shown.allSatisfy { $0.number == nil })
}

@Test func theChipSaysNumberedWhereRowsShowANumber() throws {
    func chip(_ node: String) throws -> ListInView.Chip? {
        ListInView.chip(of: "page", in: try trip(["page": node]))
    }
    #expect(try chip(numberedOn) == .init(words: "Numbered", said: "Each node shows its number."))
    #expect(try chip(#","layout":"document""# + numberedOn)?.words == "Document · Numbered")
    #expect(try chip(#","view":{"hideDone":true,"numbered":true}"#)?.words == "Done hidden · Numbered")
    #expect(try chip(#","layout":"tabs""# + numberedOn)?.words == "Tabs")
    #expect(try chip(#","layout":"cards""# + numberedOn)?.words == "Cards")
    #expect(try chip(#","kind":"search","layout":"document""# + numberedOn)?.words == "Document")
}
