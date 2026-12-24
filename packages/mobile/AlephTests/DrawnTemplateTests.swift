import Foundation
import Testing
@testable import Aleph

// The Template rows a Calendar day draws from no block, as the Mac draws them (backlog #1586,
// part 5, `DrawnTemplate`). The Mac's rule is `drawnTemplateOf` and `withDrawnRows`; the
// desktop's `snapshot-template.test.ts` holds the same days against the Mac's own answer, so
// the lines below are the ones the Mac shows.

/// An invented workspace: #entry, chosen for every day, extends #base. #entry's Template holds
/// "What happened" with "Who was there" under it, the search "Plumbing" and "Tomorrow", besides
/// its Fields and a row left empty; #base's holds "Weather". Each day below holds what its own
/// test names.
private func snapshot(days: String = "", nodes: String = "", calendarTags: String = #""calendarTags":{"day":"entry"},"#) throws -> GraphSnapshot {
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",\(calendarTags)
     "roots":{"home":"h","library":"h","calendar":"h","tags":"tg","pinned":[]},"days":{\(days)},
     "tags":{"entry":{"id":"te","extends":["base"]},"base":{"id":"tb"}},
     "fields":{"mood":{"name":"Mood","type":"free","multi":false}},
     "nodes":{"h":{"title":"Home","created":0,"updated":0},
      "tg":{"title":"Tags","created":0,"updated":0,"rows":[{"id":"te"},{"id":"tb"}]},
      "te":{"title":"entry","created":0,"updated":0,"rows":[{"id":"fx"},{"id":"t1"}]},
      "fx":{"title":"Fields","kind":"fields","created":0,"updated":0,"rows":[{"id":"mood"}]},
      "mood":{"title":"mood","created":0,"updated":0},
      "t1":{"title":"Template","kind":"template","created":0,"updated":0,"rows":[{"id":"wh"},{"id":"blank"},{"id":"pl"},{"id":"tm"}]},
      "wh":{"title":"What happened","created":0,"updated":0,"task":"todo","tags":["entry"],"note":"in a line","rows":[{"id":"who"}]},
      "who":{"title":"Who was there","created":0,"updated":0},
      "blank":{"title":"","created":0,"updated":0},
      "pl":{"title":"Plumbing","kind":"search","created":0,"updated":0,"results":["h"]},
      "tm":{"title":"Tomorrow","created":0,"updated":0},
      "tb":{"title":"base","created":0,"updated":0,"rows":[{"id":"t2"}]},
      "t2":{"title":"Template","kind":"template","created":0,"updated":0,"rows":[{"id":"we"}]},
      "we":{"title":"Weather","created":0,"updated":0}\(nodes)}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

/// What a day shows, every row open, each a line indented by its depth, a drawn row marked `~`.
private func shows(_ day: String, in s: GraphSnapshot) -> [String] {
    let dayOf = Dictionary(s.days.map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
    let plan = DrawnTemplate.plan(day: day, in: s)
    let page = s.days[day] ?? DrawnTemplate.unheld(day)
    let drawing = Outline.Drawing(page: plan, dayOf: dayOf)
    var open: Set<String> = []
    for _ in 0..<4 { open.formUnion(Outline.rows(of: page, in: s, open: open, drawing: drawing).map(\.id)) }
    return Outline.rows(of: page, in: s, open: open, drawing: drawing).map { row in
        String(repeating: "  ", count: row.depth) + (row.drawn ? "~" : "") + (s.nodes[row.node]?.title ?? "?")
    }
}

/// Every row of #entry's Template and #base's, drawn: each Template's rows ahead of the rows the day held when
/// it was copied, so the nearest tag's come first.
private let everyRow = ["~What happened", "  ~Who was there", "~Plumbing", "~Tomorrow", "~Weather"]

@Test func aDayWithTheTagAndNoCopiesDrawsEveryTemplateRow() throws {
    // A day nothing was written on: the snapshot holds no node for it.
    let s = try snapshot()
    #expect(s.days["2026-10-19"] == nil)
    #expect(shows("2026-10-19", in: s) == everyRow)
    // A day written on with nothing under it yet.
    let held = try snapshot(days: #""2026-10-20":"d20""#, nodes: #","d20":{"title":"2026-10-20 Tuesday","created":0,"updated":0}"#)
    #expect(shows("2026-10-20", in: held) == everyRow)
}

@Test func aDayWithOneRowCopiedDrawsTheRestAroundTheCopy() throws {
    let s = try snapshot(days: #""2026-10-21":"d21""#, nodes: """
    ,"d21":{"title":"2026-10-21 Wednesday","created":0,"updated":0,"rows":[{"id":"c21"}]},
     "c21":{"title":"Tomorrow: call the plumber","created":0,"updated":0,"templateSource":"tm"}
    """)
    // The rows above the copy in its Template go ahead of it; #base's, drawn first, after #entry's.
    #expect(shows("2026-10-21", in: s) == ["~What happened", "  ~Who was there", "~Plumbing", "~Weather", "Tomorrow: call the plumber"])
}

@Test func aDayWithOneRowDeletedDrawsItNoMoreNorTheRowsUnderIt() throws {
    let s = try snapshot(days: #""2026-10-22":"d22""#, nodes: #","d22":{"title":"2026-10-22 Thursday","created":0,"updated":0,"templateDeleted":["wh"]}"#)
    #expect(shows("2026-10-22", in: s) == ["~Plumbing", "~Tomorrow", "~Weather"])
}

@Test func aDayWithRowsOfItsOwnDrawsTheTemplateRowsAheadOfThem() throws {
    let s = try snapshot(days: #""2026-10-23":"d23""#, nodes: """
    ,"d23":{"title":"2026-10-23 Friday","created":0,"updated":0,"rows":[{"id":"own"}]},
     "own":{"title":"Written on the day","created":0,"updated":0}
    """)
    #expect(shows("2026-10-23", in: s) == everyRow + ["Written on the day"])
}

@Test func aTickedCopyADayHidesWithDoneIsNeitherShownNorDrawnAgain() throws {
    // "Tomorrow" was made a task on the day and ticked, and the day hides done tasks: the Mac names the copy in `hiddenRows`.
    let s = try snapshot(days: #""2026-10-27":"d27""#, nodes: """
    ,"d27":{"title":"2026-10-27 Tuesday","created":0,"updated":0,"view":{"hideDone":true},"hiddenRows":["c27"]},
     "c27":{"title":"Tomorrow","created":0,"updated":0,"task":"done","templateSource":"tm"}
    """)
    #expect(shows("2026-10-27", in: s) == ["~What happened", "  ~Who was there", "~Plumbing", "~Weather"])
    // A Mac from before the key names no hidden row: the copy is lost, and its row is drawn again.
    let before = try snapshot(days: #""2026-10-27":"d27""#, nodes: """
    ,"d27":{"title":"2026-10-27 Tuesday","created":0,"updated":0,"view":{"hideDone":true}},
     "c27":{"title":"Tomorrow","created":0,"updated":0,"task":"done","templateSource":"tm"}
    """)
    #expect(shows("2026-10-27", in: before) == everyRow)
}

@Test func aCardsDayDrawsItsTemplateRowsAsCards() throws {
    let s = try snapshot(days: #""2026-10-28":"d28""#, nodes: """
    ,"d28":{"title":"2026-10-28 Wednesday","created":0,"updated":0,"layout":"cards","rows":[{"id":"own"}]},
     "own":{"title":"Written on the day","created":0,"updated":0}
    """)
    let plan = try #require(DrawnTemplate.plan(day: "2026-10-28", in: s))
    let lines = Outline.rows(of: "d28", in: s, open: [], width: 390, drawing: Outline.Drawing(page: plan))
    let cards = lines.flatMap { $0.cards ?? [] }
    #expect(cards.map(\.node) == ["wh", "pl", "tm", "we", "own"])
    #expect(cards.map(\.drawn) == [true, true, true, true, false])
    // A drawn card starts no group.
    #expect(GroupHeads.entries(of: lines).map(\.node) == ["own"])
}

@Test func aRowCopiedAloneDrawsTheRowsUnderItInIt() throws {
    let s = try snapshot(days: #""2026-10-24":"d24""#, nodes: """
    ,"d24":{"title":"2026-10-24 Saturday","created":0,"updated":0,"rows":[{"id":"c24"}]},
     "c24":{"title":"What happened","created":0,"updated":0,"templateSource":"wh"}
    """)
    #expect(shows("2026-10-24", in: s) == ["~Weather", "What happened", "  ~Who was there", "~Plumbing", "~Tomorrow"])
    // The copy has a row to open, a drawn one.
    let plan = try #require(DrawnTemplate.plan(day: "2026-10-24", in: s))
    let rows = Outline.rows(of: "d24", in: s, open: [], drawing: Outline.Drawing(page: plan))
    #expect(rows.first { $0.node == "c24" }?.holds == true)
    // A page inside the day, the copy's own, draws it too, and so does the day read as a document.
    #expect(Outline.rows(of: "c24", in: s, open: [], drawing: Outline.Drawing(page: plan)).map(\.node) == ["who"])
    let document = Outline.document(of: "d24", in: s, drawn: plan)
    #expect(document.map { "\($0.drawn ? "~" : "")\($0.node) \($0.heading.map(String.init) ?? "-")" } == ["~we -", "c24 1", "~who -", "~pl -", "~tm -"])
}

@Test func aListAViewOrdersShowsTheDrawnRowsFirstInTheOrderDrawn() throws {
    let s = try snapshot(days: #""2026-10-25":"d25""#, nodes: """
    ,"d25":{"title":"2026-10-25 Sunday","created":0,"updated":0,"view":{"sort":{"by":"text"}},"rows":[{"id":"ap"},{"id":"zi"}]},
     "ap":{"title":"Apples picked","created":0,"updated":0},"zi":{"title":"Zinnias planted","created":0,"updated":0}
    """)
    #expect(shows("2026-10-25", in: s) == ["~Weather", "~What happened", "  ~Who was there", "~Plumbing", "~Tomorrow", "Apples picked", "Zinnias planted"])
}

@Test func aDayOfALevelWithNoTagDrawsNothing() throws {
    let days = #""2026-10-23":"d23""#
    let nodes = #","d23":{"title":"2026-10-23 Friday","created":0,"updated":0,"rows":[{"id":"own"}]},"own":{"title":"Written on the day","created":0,"updated":0}"#
    // A Mac that writes no key, as one before it did, and a Mac whose days have no tag, the months one.
    for tags in ["", #""calendarTags":{"month":"entry"},"#] {
        let s = try snapshot(days: days, nodes: nodes, calendarTags: tags)
        #expect(DrawnTemplate.plan(day: "2026-10-23", in: s) == nil)
        #expect(shows("2026-10-23", in: s) == ["Written on the day"])
        #expect(shows("2026-10-19", in: s) == [])
    }
}

@Test func aDayThatCarriesTheTagAsItsOwnDrawsNothing() throws {
    // Its copies are made, and are its rows.
    let s = try snapshot(days: #""2026-10-26":"d26""#, nodes: """
    ,"d26":{"title":"2026-10-26 Monday","created":0,"updated":0,"tags":["entry"],"rows":[{"id":"c26"}]},
     "c26":{"title":"Weather","created":0,"updated":0,"templateSource":"we"}
    """)
    #expect(DrawnTemplate.plan(day: "2026-10-26", in: s) == nil)
    #expect(shows("2026-10-26", in: s) == ["Weather"])
}

@Test func aDrawnRowReadsAsItsCopyAndADrawnSearchAsOneNotYetRun() throws {
    let s = try snapshot()
    let plan = try #require(DrawnTemplate.plan(day: "2026-10-19", in: s))
    let rows = Outline.rows(of: plan.day, in: s, open: [], drawing: Outline.Drawing(page: plan))
    #expect(rows.map(\.drawn) == [true, true, true, true])
    // "What happened" opens on the row under it; the search shows no results, the Template search's being run for the Template.
    #expect(rows.map(\.holds) == [true, false, false, false])
    // The copy takes the text and the kind, and none of the task, the tags or the note.
    let copy = DrawnTemplate.asCopy(try #require(s.nodes["wh"]))
    #expect(copy.title == "What happened" && copy.task == nil && copy.tags == nil && copy.note == nil && copy.rows == nil)
    #expect(DrawnTemplate.asCopy(try #require(s.nodes["pl"])).kind == "search")
    #expect(DrawnTemplate.asCopy(try #require(s.nodes["t1"])).kind == nil)
}

@Test func aDayMetAsARowDrawsItsOwnRows() throws {
    let s = try snapshot(days: #""2026-10-22":"d22","2026-10-23":"d23""#, nodes: """
    ,"m10":{"title":"2026-10 October","created":0,"updated":0,"rows":[{"id":"d22"},{"id":"d23"}]},
     "d22":{"title":"2026-10-22 Thursday","created":0,"updated":0,"templateDeleted":["wh","tm","pl","we"]},
     "d23":{"title":"2026-10-23 Friday","created":0,"updated":0}
    """)
    let dayOf = Dictionary(s.days.map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
    let drawing = Outline.Drawing(page: nil, dayOf: dayOf)
    let closed = Outline.rows(of: "m10", in: s, open: [], drawing: drawing)
    // A day that draws rows has rows to open; one that has deleted every Template row has none.
    #expect(closed.map(\.holds) == [nil, true])
    let open = Outline.rows(of: "m10", in: s, open: [try #require(closed.last?.id)], drawing: drawing)
    #expect(open.map(\.node) == ["d22", "d23", "wh", "pl", "tm", "we"])
}

@Test func aTemplateFarthestUpTheLineageComesFirstEachTagOnce() throws {
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"","roots":{"home":"h","library":"h","calendar":"h","tags":"h","pinned":[]},
     "days":{},"fields":{},"nodes":{"h":{"title":"Home","created":0,"updated":0}},
     "tags":{"a":{"id":"1","extends":["b","c"]},"b":{"id":"2","extends":["d"]},"c":{"id":"3","extends":["d"]},"d":{"id":"4","extends":["a"]},"e":{"id":"5"}}}
    """
    let s = try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
    #expect(DrawnTemplate.lineage(of: "a", in: s) == ["d", "b", "c", "a"])
    #expect(DrawnTemplate.lineage(of: "e", in: s) == ["e"])
}
