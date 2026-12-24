import Foundation
import SwiftUI
import CoreText
import Testing
@testable import Aleph

// The outline a page shows and the text a row draws, over the snapshot
// fixture the desktop writes (`snapshot.test.ts`, ALEPH_WRITE_FIXTURES).

private let fixture: GraphSnapshot = {
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let data = try! Data(contentsOf: root.appending(path: "shared/fixtures/snapshot.json"))
    return try! JSONDecoder().decode(GraphSnapshot.self, from: data)
}()

private func node(titled title: String) -> String {
    fixture.nodes.first { $0.value.title == title }!.key
}

@Test func aClosedPageShowsItsRowsAlone() {
    let home = fixture.roots.home
    let rows = Outline.rows(of: home, in: fixture, open: [])
    #expect(rows.map(\.node) == fixture.nodes[home]!.rows!.map(\.id))
    #expect(rows.allSatisfy { $0.depth == 0 })
}

@Test func anOpenedRowShowsItsRowsUnderIt() {
    // The project's page: its step, opened, shows the detail under it.
    let project = node(titled: "Project")
    let step = node(titled: "See Ana run pnpm backlog and this, on the site")
    let stepKey = Outline.rows(of: project, in: fixture, open: []).first { $0.node == step }!.id
    let opened = Outline.rows(of: project, in: fixture, open: [stepKey])
    let at = opened.firstIndex { $0.id == stepKey }!
    #expect(opened[at + 1].node == node(titled: "A detail"))
    #expect(opened[at + 1].depth == 1)
    #expect(opened[at + 1].clone)
    #expect(opened.count == Outline.rows(of: project, in: fixture, open: []).count + 1)
}

@Test func aNodeShownTwiceOpensInEachPlaceOnItsOwn() {
    let twice = SnapshotNode(
        title: "Twice", runs: nil, kind: nil, note: nil, task: nil, closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: [Row(id: "child", clone: nil)], results: nil, orphan: nil
    )
    let page = SnapshotNode(
        title: "Page", runs: nil, kind: nil, note: nil, task: nil, closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: [Row(id: "twice", clone: nil), Row(id: "twice", clone: true)],
        results: nil, orphan: nil
    )
    let child = SnapshotNode(
        title: "Child", runs: nil, kind: nil, note: nil, task: nil, closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: nil, results: nil, orphan: nil
    )
    let s = GraphSnapshot(
        version: 1, writtenAt: 0, orgSha256: "", resultsSha256: "", roots: fixture.roots,
        days: [:], tags: [:], fields: [:], nodes: ["page": page, "twice": twice, "child": child]
    )
    let top = Outline.rows(of: "page", in: s, open: [])
    #expect(top.count == 2)
    #expect(top[0].id != top[1].id)
    let opened = Outline.rows(of: "page", in: s, open: [top[1].id])
    #expect(opened.map(\.node) == ["twice", "twice", "child"])
}

@Test func aSearchNodeListsItsResults() {
    let search = fixture.nodes.first { $0.value.kind == "search" }!
    let rows = Outline.rows(of: search.key, in: fixture, open: [])
    #expect(rows.map(\.node) == search.value.results!)
}

@Test func aRowThatHoldsItsOwnPageStops() {
    // A node whose row holds the page's own node: no deeper, and marked.
    var nodes = fixture.nodes
    let page = node(titled: "Project")
    let child = fixture.nodes[page]!.rows!.first!.id
    let looped = SnapshotNode(
        title: nodes[child]!.title, runs: nil, kind: nil, note: nil, task: nil, closedAt: nil,
        created: 0, updated: 0, tags: nil, aliases: nil, fields: nil,
        rows: [Row(id: page, clone: true)], results: nil, orphan: nil
    )
    nodes[child] = looped
    let s = GraphSnapshot(
        version: 1, writtenAt: 0, orgSha256: "", resultsSha256: "", roots: fixture.roots,
        days: [:], tags: [:], fields: [:], nodes: nodes
    )
    let key = Outline.rows(of: page, in: s, open: []).first { $0.node == child }!.id
    let rows = Outline.rows(of: page, in: s, open: [key, "\(key)/0:\(page)"])
    let back = rows.first { $0.node == page }!
    #expect(back.cycle)
    #expect(back.depth == 1)
    #expect(rows.count == fixture.nodes[page]!.rows!.count + 1)
}

@Test func mentionedInListsTheRowsThatLinkAndNoFieldsHolder() async {
    let derived = await Derived.of(fixture)
    func group(_ title: String, of id: String) -> [String]? {
        derived.relations.groups(of: id, cameThrough: nil).first { $0.title == title }?.entries.map(\.node)
    }
    let person = node(titled: "Ana")
    let lunch = node(titled: "Lunch with Ana")
    let step = node(titled: "See Ana run pnpm backlog and this, on the site")
    #expect(Set(group("Mentioned in", of: person) ?? []).isSuperset(of: [lunch, step]))
    // Project holds Done as its status: the Mac lists it under "Appears as Status", never under "Mentioned in".
    let done = node(titled: "Done")
    #expect(group("Mentioned in", of: done)?.contains(node(titled: "Project")) != true)
    #expect(group("Appears as Status", of: done)?.contains(node(titled: "Project")) == true)
}

@Test func aRowsRunsBecomeItsText() {
    let step = fixture.nodes[node(titled: "See Ana run pnpm backlog and this, on the site")]!
    let text = RowText.string(of: step, tags: fixture.tags)
    #expect(String(text.characters) == "See Ana run pnpm backlog and this, on the site")
    let ana = text.runs.first { $0.link != nil && $0.link?.scheme == "aleph-node" }!
    #expect(RowText.node(of: ana.link!) == node(titled: "Ana"))
    #expect(ana.inlinePresentationIntent == .stronglyEmphasized)
    let web = text.runs.first { $0.link?.scheme == "https" }!
    #expect(web.link == URL(string: "https://example.com"))
    // The site's icon, or a globe, goes right before the web link (docs/plans/web-link-pill.md).
    let pieces = RowText.pieces(of: step, tags: fixture.tags)
    let mark = pieces.firstIndex(of: .icon(href: "https://example.com"))!
    guard case .text(let after) = pieces[mark + 1] else { Issue.record("no text after the mark"); return }
    #expect(after.runs.first?.link == URL(string: "https://example.com"))
}

@Test func aSitesIconIsReadFromTheSnapshotBySite() throws {
    #expect(RowText.site(of: "https://www.Example.com/a?b") == "example.com")
    #expect(RowText.site(of: "http://figma.com") == "figma.com")
    #expect(RowText.site(of: "file:///x") == nil)
    // A one-pixel PNG, 16 points across once decoded; an SVG the phone can't draw is left out.
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    let data = try JSONSerialization.data(withJSONObject: [
        "version": 1, "writtenAt": 0, "orgSha256": "", "resultsSha256": "",
        "roots": ["home": "h", "library": "l", "calendar": "c", "tags": "t", "pinned": [String]()],
        "days": [String: String](), "tags": [String: String](), "fields": [String: String](),
        "nodes": [String: String](),
        "siteIcons": ["example.com": "data:image/png;base64,\(png)", "drawn.org": "data:image/svg+xml;base64,PHN2Zy8+"],
    ])
    let snapshot = try JSONDecoder().decode(GraphSnapshot.self, from: data)
    let icons = RowText.icons(of: snapshot)
    #expect(Set(icons.keys) == ["example.com"])
    #expect(icons["example.com"]!.size == CGSize(width: 16, height: 16))
}

@Test func aTaggedRowEndsWithItsTags() {
    let write = fixture.nodes[node(titled: "Write the thing")]!
    let text = String(RowText.string(of: write, tags: fixture.tags).characters)
    #expect(text.hasPrefix("Write the thing"))
    // The tag icon, a glyph of a font of its own, then the name, between
    // the chip's padding, a blank glyph of the same font: no #.
    #expect(text.hasSuffix(" \u{E001}\u{E000}task\u{E001}"))
    #expect(!text.contains("#"))
}

// The tag icon's font (`Fonts/AlephTag.ttf`) is bundled and holds the glyph.
@Test func theTagIconsFontHoldsItsGlyph() {
    Face.register()
    let font = CTFontCreateWithName("AlephTag-Regular" as CFString, 13, nil)
    #expect(CTFontCopyPostScriptName(font) as String == "AlephTag-Regular")
    var glyph: CGGlyph = 0
    var char: UniChar = 0xE000
    #expect(CTFontGetGlyphsForCharacters(font, &char, &glyph, 1))
    #expect(glyph != 0)
    // The chip's padding: a blank glyph half an em wide (backlog #1777).
    var pad: CGGlyph = 0
    var padChar: UniChar = 0xE001
    #expect(CTFontGetGlyphsForCharacters(font, &padChar, &pad, 1))
    var advance = CGSize.zero
    CTFontGetAdvancesForGlyphs(font, .horizontal, &pad, &advance, 1)
    #expect(pad != 0 && abs(advance.width - 6.5) < 0.01)
}

// A colour of your own (the snapshot's `#3a7bd5`) takes its hue and strength
// at the lightness the palette's names take: 0.5 light, 0.74 dark.
@Test func aColourOfYourOwnTakesThePalettesLightness() {
    #expect(fixture.tags["idea"]?.color == "#3a7bd5")
    let own = TagColors.tint("#3a7bd5")!
    let picked = OKLCH(hex: 0x3a7bd5)
    #expect(abs(own.light.l - 0.5) < 1e-9 && abs(own.dark.l - 0.74) < 1e-9)
    #expect(abs(own.light.h - picked.h) < 1e-9 && own.light.c <= 0.2)
    #expect(TagColors.tint("#zzzzzz") == nil)
    #expect(OKLCH(hex: 0x3c4ac4).hex == 0x3c4ac4)
}

// Several coloured tags mix in oklch, the hue the shorter way round: a
// yellow and a blue make a green, strong enough to read as a colour (your
// answer of 2026-11-13). Tags with no colour take no share.
@Test func aRowsTagsMixTheirColoursIntoAGreen() {
    let yellow = TagColors.tint("yellow")!.light
    let blue = TagColors.tint("blue")!.light
    let mixed = OKLCH.mix(yellow, 0.5, blue)
    #expect(mixed.h > 120 && mixed.h < 200)
    #expect(mixed.c > 0.08)
    #expect(TagColors.tint("nonsense") == nil)
}

// A closed row with several coloured tags draws its halo as a ring through
// their colours (backlog 01a1fe5d-4): from 12 o'clock, evenly spaced, the
// first colour again at the end so it closes with no seam, each stretch mixed
// in OKLab. One tag, or none with a colour, keeps the bullet's own tint.
@Test func aHaloRingClosesOnItsFirstColourAndMixesInOKLab() {
    #expect(TagColors.haloRing([]) == nil)
    #expect(TagColors.haloRing(["red"]) == nil)
    #expect(TagColors.haloRing(["red", nil, "nonsense"]) == nil)

    let ring = TagColors.haloRing(["red", "green", "blue"])!
    // One run of steps a tag, and the closing stop.
    #expect(ring.count == 3 * 12 + 1)
    #expect(ring.first!.location == 0 && ring.last!.location == 1)
    // The seam: the ring ends on the colour it begins with, in both themes.
    #expect(ring.last!.light == ring.first!.light && ring.last!.dark == ring.first!.dark)
    // Evenly spaced, and in order.
    #expect(zip(ring, ring.dropFirst()).allSatisfy { $0.location < $1.location })
    #expect(abs(ring[12].location - 1.0 / 3) < 1e-9 && abs(ring[24].location - 2.0 / 3) < 1e-9)
    // Each tag's colour stands at its place, near the ghost's lightness (a strong tint is clipped into sRGB).
    let first = OKLCH(hex: ring[0].light), second = OKLCH(hex: ring[12].light), third = OKLCH(hex: ring[24].light)
    #expect(abs(first.l - second.l) < 0.08 && abs(second.l - third.l) < 0.08)
    #expect(abs(first.h - second.h) > 30 && abs(second.h - third.h) > 30)

    // Between two colours the mix is OKLab's straight line, not oklch's
    // turn of the hue: the middle of a red and a green is a muted colour.
    let a = OKLCH(l: 0.78, c: 0.2, h: 22), b = OKLCH(l: 0.78, c: 0.14, h: 148)
    let mid = OKLCH.mixedInLab(a, 0.5, b)
    let expectedA = 0.2 * cos(22 * Double.pi / 180) * 0.5 + 0.14 * cos(148 * Double.pi / 180) * 0.5
    let expectedB = 0.2 * sin(22 * Double.pi / 180) * 0.5 + 0.14 * sin(148 * Double.pi / 180) * 0.5
    #expect(abs(mid.c - (expectedA * expectedA + expectedB * expectedB).squareRoot()) < 1e-9)
    #expect(mid.c < OKLCH.mix(a, 0.5, b).c)
    #expect(OKLCH.mixedInLab(a, 0, b).hex == a.hex && OKLCH.mixedInLab(a, 1, b).hex == b.hex)
}

// A place's page lists Made here, the notes made there, newest first, as the
// Mac's does (backlog 01a1ec4c-d1e4), and only a place with coordinates, a place
// on the Mac's map (backlog #1801): the fixture's step was made at Project, which has none.
@Test func onlyAPlaceWithCoordinatesListsTheNotesMadeThere() async {
    let derived = await Derived.of(fixture)
    let project = node(titled: "Project")
    #expect(fixture.nodes[node(titled: "See Ana run pnpm backlog and this, on the site")]?.madeAt == project)
    #expect(derived.relations.madeHere[project] == nil)
    #expect(derived.relations.groups(of: project, cameThrough: nil).contains { $0.title == "Made here" } == false)
}

@Test func aFilteredListShowsTheRowsItsFilterShowsUnderTheirParents() throws {
    // The Mac's filter, run into the snapshot (docs/plans/view-filter.md):
    // Plans shows Review and Meetings, and Meetings its budget call alone.
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"plans","library":"plans","calendar":"plans","tags":"plans","pinned":[]},
     "days":{},"tags":{},"fields":{},
     "nodes":{
      "plans":{"title":"Plans","created":0,"updated":0,
        "rows":[{"id":"review"},{"id":"holidays"},{"id":"meetings"}],
        "filter":{"matched":2,"total":6,"shown":{"plans":["review","meetings"],"meetings":["call"]}}},
      "review":{"title":"Q1 budget review","created":0,"updated":0,"rows":[{"id":"detail"}]},
      "detail":{"title":"a detail of it","created":0,"updated":0},
      "holidays":{"title":"Holidays","created":0,"updated":0},
      "meetings":{"title":"Meetings","created":0,"updated":0,"rows":[{"id":"call"},{"id":"standup"}]},
      "call":{"title":"the budget call","created":0,"updated":0},
      "standup":{"title":"standup","created":0,"updated":0}
     }}
    """
    let s = try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
    #expect(s.nodes["plans"]?.filter == SnapshotFilter(matched: 2, total: 6, shown: ["plans": ["review", "meetings"], "meetings": ["call"]]))
    let top = Outline.rows(of: "plans", in: s, open: [])
    #expect(top.map(\.node) == ["review", "meetings"])
    // Review matched with its rows left out: nothing to open. Meetings opens on its call.
    #expect(top[0].holds == false)
    #expect(top[1].holds == true)
    let opened = Outline.rows(of: "plans", in: s, open: Set(top.map(\.id)))
    #expect(opened.map(\.node) == ["review", "meetings", "call"])
    // Its own page, opened from the list, shows all of its rows.
    #expect(Outline.rows(of: "meetings", in: s, open: []).map(\.node) == ["call", "standup"])
}

@Test func theLibrarysFilterPicksItsNodesAndLeavesTheirRowsWhole() throws {
    // The Library's filter (docs/plans/library-filter.md) tests its own nodes
    // alone: Saga matches, Errands doesn't, and Saga opened in place shows
    // both of its rows, which the filter never tested.
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"library","library":"library","calendar":"library","tags":"library","pinned":[]},
     "days":{},"tags":{},"fields":{},
     "nodes":{
      "library":{"title":"Library","created":0,"updated":0,
        "rows":[{"id":"saga"},{"id":"errands"}],
        "filter":{"matched":1,"total":2,"shown":{"library":["saga"]},"ownRows":true}},
      "saga":{"title":"A long saga","created":0,"updated":0,"rows":[{"id":"first"},{"id":"second"}]},
      "first":{"title":"the first chapter","created":0,"updated":0},
      "second":{"title":"the second chapter","created":0,"updated":0},
      "errands":{"title":"Errands","created":0,"updated":0,"rows":[{"id":"milk"}]},
      "milk":{"title":"milk","created":0,"updated":0}
     }}
    """
    let s = try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
    #expect(s.nodes["library"]?.filter?.ownRows == true)
    let top = Outline.rows(of: "library", in: s, open: [])
    #expect(top.map(\.node) == ["saga"])
    #expect(top[0].holds == true)
    let opened = Outline.rows(of: "library", in: s, open: [top[0].id])
    #expect(opened.map(\.node) == ["saga", "first", "second"])
}

// A formula whose value is a list (docs/plans/fx6-nodes-and-lists.md, D30 and section 8): its
// items stand under the rows typed there, set apart by a rule. The nodes are rows like any other;
// the plain values are one row that holds them all, since a value opens nothing.
@Test func aFormulasListOfNodesStandsUnderTheRowsTypedThereBehindARule() {
    let budget = node(titled: "Budget")
    let top = Outline.rows(of: budget, in: fixture, open: [])
    let costs = top.first { $0.node == node(titled: "Costs =DESCENDANTS([[Monthly]])") }!
    // Closed, the page shows the formula's row alone.
    #expect(top.allSatisfy { $0.values == nil && !$0.ruled })
    let opened = Outline.rows(of: budget, in: fixture, open: [costs.id])
    let under = opened.filter { $0.id.hasPrefix(costs.id + "/") }
    #expect(under.map { fixture.nodes[$0.node]!.title } == ["Check these in March", "Rent =800", "Food =120", "45"])
    #expect(under.map(\.ruled) == [false, true, false, false])
    #expect(under.allSatisfy { $0.depth == costs.depth + 1 && $0.values == nil })
    // Each row has a key of its own, so each opens on its own.
    #expect(Set(under.map(\.id)).count == 4)
}

@Test func aFormulasListOfValuesIsOneRowUnderIt() {
    let budget = node(titled: "Budget")
    let halves = Outline.rows(of: budget, in: fixture, open: []).first { $0.node == node(titled: "Halves =DESCENDANTS([[Monthly]])/2") }!
    let opened = Outline.rows(of: budget, in: fixture, open: [halves.id])
    let under = opened.filter { $0.id.hasPrefix(halves.id + "/") }
    #expect(under.count == 1)
    #expect(under[0].values == ["400", "60", "22.5"])
    #expect(under[0].node == halves.node)
    #expect(under[0].depth == halves.depth + 1)
    // No row is typed under it, so no rule stands above its values.
    #expect(under[0].ruled == false)
}

/// A page of formulas, in JSON: a list of nodes with no row typed under it, plain values under a typed
/// row, an empty list, and a list with two typed rows, on a page whose filter shows one of the two.
private func listsSnapshot() throws -> GraphSnapshot {
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"shed","library":"shed","calendar":"shed","tags":"shed","pinned":[]},
     "days":{},"tags":{},"fields":{},
     "nodes":{
      "shed":{"title":"Shed","created":0,"updated":0,"rows":[{"id":"open"},{"id":"hours"},{"id":"none"},{"id":"picked"}],
        "filter":{"matched":2,"total":8,"shown":{"shed":["open","hours","none","picked"],"hours":["three"],"picked":["kept"]}}},
      "open":{"title":"Open =REFS(THIS)","kind":"formula","created":0,"updated":0,
        "formula":{"name":"Open","value":"Fix the door and Order felt","more":2},"results":["door","felt"]},
      "door":{"title":"Fix the door","created":0,"updated":0,"rows":[{"id":"hinge"}]},
      "hinge":{"title":"Oil the hinge","created":0,"updated":0},
      "felt":{"title":"Order felt","created":0,"updated":0},
      "hours":{"title":"Hours =CHILDREN*2","kind":"formula","created":0,"updated":0,"rows":[{"id":"three"}],
        "formula":{"name":"Hours","value":"6","items":["6"]}},
      "three":{"title":"3","created":0,"updated":0},
      "none":{"title":"Done =FILTER(CHILDREN; CHILDREN>9)","kind":"formula","created":0,"updated":0,
        "formula":{"name":"Done","value":"None"}},
      "picked":{"title":"Picked =LINKS(THIS)","kind":"formula","created":0,"updated":0,"rows":[{"id":"kept"},{"id":"hidden"}],
        "formula":{"name":"Picked","value":"Order felt"},"results":["felt"]},
      "kept":{"title":"kept by the filter","created":0,"updated":0},
      "hidden":{"title":"left out by the filter","created":0,"updated":0}
     }}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

@Test func aRuleStandsAboveAListOnlyWhereRowsAreTypedAboveIt() throws {
    let s = try listsSnapshot()
    let top = Outline.rows(of: "shed", in: s, open: [])
    #expect(top.map(\.node) == ["open", "hours", "none", "picked"])
    // Under the page's filter each row says whether it opens: a list's items count, an empty list's don't.
    #expect(top.map(\.holds) == [true, true, false, true])
    let opened = Outline.rows(of: "shed", in: s, open: Set(top.map(\.id)))
    #expect(opened.map(\.node) == ["open", "door", "felt", "hours", "three", "hours", "none", "picked", "kept", "felt"])
    // Nodes with no row typed above them: no rule. The count of items left out draws nothing.
    #expect(opened[1].ruled == false && opened[2].ruled == false)
    // An item is its node. Under the page's filter it shows the rows the filter names under it, as a
    // search's result does; on the formula's own page, with no filter, it opens on its own rows.
    #expect(opened[1].holds == false)
    #expect(Outline.rows(of: "open", in: s, open: [])[0].holds == nil)
    #expect(Outline.hasContent(s.nodes["door"]!))
    // Plain values under a typed row: one row of them, behind the rule.
    #expect(opened[5].values == ["6"])
    #expect(opened[5].ruled)
    #expect(opened[4].ruled == false)
    // A filter picks among the rows typed under a formula, and its list stands whole, as a search node's results do.
    #expect(opened[9].ruled)
}

@Test func theNodesOfAFormulasListReadAsParagraphsInADocument() throws {
    let s = try listsSnapshot()
    // Fix the door holds a row, yet as an item of the list it is a paragraph with its rows closed.
    let rows = Outline.document(of: "open", in: s)
    #expect(rows.map(\.node) == ["door", "felt"])
    #expect(rows.allSatisfy { $0.heading == nil })
    // A row typed under a formula keeps its place among the page's rows.
    #expect(Outline.document(of: "hours", in: s).map(\.node) == ["three"])
}

// A node read as a document (docs/plans/document-view.md, part 5): a row with rows is a heading at its
// depth, a row without a paragraph, every row open; a search node's results are paragraphs.
private func tinySnapshot() -> GraphSnapshot {
    func node(_ title: String, rows: [String] = [], kind: String? = nil, results: [String]? = nil, layout: String? = nil) -> String {
        let r = rows.map { "{\"id\":\"\($0)\"}" }.joined(separator: ",")
        let res = results.map { ",\"results\":[" + $0.map { "\"\($0)\"" }.joined(separator: ",") + "]" } ?? ""
        let k = kind.map { ",\"kind\":\"\($0)\"" } ?? ""
        let l = layout.map { ",\"layout\":\"\($0)\"" } ?? ""
        return "{\"title\":\"\(title)\",\"created\":0,\"updated\":0,\"rows\":[\(r)]\(res)\(k)\(l)}"
    }
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"","roots":{"home":"page","library":"lib","calendar":"cal","tags":"tags","pinned":[]},
     "days":{},"tags":{},"fields":{},"nodes":{
      "page":\(node("Essay", rows: ["a", "b", "q"], layout: "document")),
      "a":\(node("Part one", rows: ["a1", "a2"])),
      "a1":\(node("Chapter", rows: ["a1x"])),
      "a1x":\(node("A line")),
      "a2":\(node("Second line")),
      "b":\(node("Loose paragraph")),
      "q":\(node("Pointed", rows: [], kind: "search", results: ["b", "a1"])),
      "lib":\(node("Library")),"cal":\(node("Calendar")),"tags":\(node("Tags"))}}
    """
    return try! JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

@Test func aDocumentReadsRowsWithRowsAsHeadingsByDepthAndTheRestAsParagraphs() {
    let s = tinySnapshot()
    #expect(s.nodes["page"]?.layout == "document")
    let rows = Outline.document(of: "page", in: s)
    #expect(rows.map(\.node) == ["a", "a1", "a1x", "a2", "b", "q", "b", "a1"])
    #expect(rows.map(\.heading) == [1, 2, nil, nil, nil, 1, nil, nil])
}

@Test func aSearchNodesResultsReadAsParagraphsWithTheirRowsClosed() {
    let s = tinySnapshot()
    // a1 holds a row, yet as a result it is a paragraph, not a heading.
    let rows = Outline.document(of: "q", in: s)
    #expect(rows.map(\.node) == ["b", "a1"])
    #expect(rows.allSatisfy { $0.heading == nil })
}

// A search's results new since its last look (docs/plans/new-since-you-looked.md, the phone's half; #132).
@Test func resultsNewSinceTheLastLookAreMarkedAndTheFirstLookMarksNothing() {
    #expect(NewResults.fresh(["a", "b"], seen: nil).isEmpty)
    #expect(NewResults.fresh(["a", "b", "c"], seen: ["a", "b"]) == ["c"])
    #expect(NewResults.fresh(["a"], seen: ["a", "b"]).isEmpty)
    let long = (0...NewResults.most).map(String.init)
    #expect(NewResults.fresh(long, seen: []).isEmpty)
}

@Test func theLastLookIsKeptPerNodeAndDroppedPastTheLimit() {
    let defaults = UserDefaults(suiteName: "aleph.tests.new-results")!
    defaults.removePersistentDomain(forName: "aleph.tests.new-results")
    #expect(NewResults.read("n", from: defaults) == nil)
    NewResults.keep("n", ["a", "b"], in: defaults)
    #expect(NewResults.read("n", from: defaults) == ["a", "b"])
    #expect(NewResults.read("other", from: defaults) == nil)
    NewResults.keep("n", (0...NewResults.most).map(String.init), in: defaults)
    #expect(NewResults.read("n", from: defaults) == nil)
}

// The Calendar's page opens on this year and this month, so this month's
// days show at once and today's page is one tap away (backlog #1825). A
// month or year the Calendar doesn't hold yet stays out, and no other page
// opens anything.
@Test func theCalendarOpensOnThisMonthAndItsDays() throws {
    let calendar = fixture.roots.calendar
    func at(_ text: String) -> Date { ISO8601DateFormatter().date(from: text + "T12:00:00Z")! }
    func opening(_ page: String, now: Date) -> Set<String> {
        CalendarNames.opening(of: page, in: fixture, entries: CalendarNames.entries(in: fixture, now: now), now: now) {
            Outline.rows(of: page, in: fixture, open: $0)
        }
    }
    let now = at("2026-10-20")
    let open = opening(calendar, now: now)
    let rows = Outline.rows(of: calendar, in: fixture, open: open)
    let names = CalendarNames.entries(in: fixture, now: now)
    #expect(rows.map { names[$0.node]?.name } == ["2026", "October", "Tuesday, 20 October"])
    #expect(rows.map(\.depth) == [0, 1, 2])
    // Another month of the year: the year opens, and its months show.
    let november = opening(calendar, now: at("2026-11-03"))
    #expect(Outline.rows(of: calendar, in: fixture, open: november).map { names[$0.node]?.name } == ["2026", "October"])
    // A year the Calendar doesn't hold, or another page: nothing opens.
    #expect(opening(calendar, now: at("2027-01-04")).isEmpty)
    #expect(opening(fixture.roots.home, now: now).isEmpty)
}
