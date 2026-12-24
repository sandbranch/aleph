import Foundation
import Testing
@testable import Aleph

// A tagged node's fields as the Mac's Properties table lists them (backlog #1774): the
// fields its tags give, the times Aleph fills in worked out from the node's own, and
// "Required" on an empty field a tag requires. The Mac's rule is `fieldPlace` and
// `fieldHasValue` (`lib/property-tray.ts`); the snapshot's side is held by the desktop's
// `snapshot-fields.test.ts`.

private let utc = TimeZone(identifier: "UTC")!
/// 2026-10-08 14:05, 2026-10-09 08:30 and 2026-10-10 18:45, UTC.
private let made = 1_791_468_300_000.0, edited = 1_791_534_600_000.0, ticked = 1_791_657_900_000.0

/// An invented workspace: #job gives stage (Required), made (Block created), finished (Task done),
/// touched (Last edited) and notes; #client extends it and adds budget (Required); #journal, chosen
/// for every day, gives mood (Required) and stage.
private func snapshot(nodes: String) throws -> GraphSnapshot {
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"h","library":"h","calendar":"h","tags":"h","pinned":[]},"days":{},
     "tags":{"job":{"id":"t1","fields":[{"field":"stage","required":true},{"field":"made"},{"field":"finished"},{"field":"touched"},{"field":"notes"}]},
             "client":{"id":"t2","extends":["job"],"fields":[{"field":"stage","required":true},{"field":"made"},{"field":"finished"},{"field":"touched"},{"field":"notes"},{"field":"budget","required":true}]},
             "journal":{"id":"t3","fields":[{"field":"mood","required":true},{"field":"stage"}]},
             "plain":{"id":"t4"}},
     "fields":{"stage":{"name":"Stage","type":"free","multi":false},
               "made":{"name":"Started","type":"date","multi":false,"dateShow":"both","setBy":"created"},
               "finished":{"name":"Finished","type":"date","multi":false,"dateShow":"day","setBy":"done"},
               "touched":{"name":"Touched","type":"date","multi":false,"setBy":"edited"},
               "notes":{"name":"Notes","type":"free","multi":true},
               "budget":{"name":"Budget","type":"number","multi":false},
               "mood":{"name":"Mood","type":"free","multi":false},
               "key:colour":{"name":"colour","type":"free","multi":true}},
     "nodes":{"h":{"title":"Home","created":0,"updated":0},\(nodes)}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

private func lines(_ id: String, _ s: GraphSnapshot) throws -> [FieldTable.Line] {
    FieldTable.lines(of: try #require(s.nodes[id]), in: s, zone: utc)
}

private func line(_ field: String, _ cell: FieldTable.Cell) -> FieldTable.Line {
    FieldTable.Line(field: field, cell: cell)
}

@Test func aTaggedNodeListsItsTagsFieldsWithTheTimesAlephFillsInAndRequired() throws {
    let s = try snapshot(nodes: """
    "fence":{"title":"Paint the fence","created":\(made),"updated":\(edited),"task":"done","closedAt":\(ticked),"tags":["job"],
             "fields":[{"field":"notes","values":["Two coats"]}]}
    """)
    // The tag's order; the empty optional field (none here) left out, the empty required one marked.
    #expect(try lines("fence", s) == [
        line("stage", .required),
        line("made", .time("2026-10-08T14:05")),
        line("finished", .time("2026-10-10T18:45")),
        line("touched", .time("2026-10-09T08:30")),
        line("notes", .values(["Two coats"])),
    ])
}

@Test func anOpenTasksDoneTimeAndAnEmptyOptionalFieldShowNothing() throws {
    let s = try snapshot(nodes: """
    "roof":{"title":"Fix the roof","created":\(made),"updated":\(made),"task":"todo","tags":["job"],
            "fields":[{"field":"stage","values":["Quoted"]}]}
    """)
    // Stage holds a value, so Required goes; Task done has none yet; Notes waits in the Mac's tray.
    #expect(try lines("roof", s).map(\.field) == ["stage", "made", "touched"])
    #expect(try lines("roof", s).first == line("stage", .values(["Quoted"])))
}

@Test func aFieldTookOffShowsNothingUntilItHoldsAValue() throws {
    let s = try snapshot(nodes: """
    "shed":{"title":"Build a shed","created":\(made),"updated":\(made),"tags":["job"],"hidden":["made","stage","notes"],
            "fields":[{"field":"notes","values":["Pine"]}]}
    """)
    #expect(try lines("shed", s) == [line("touched", .time("2026-10-08T14:05")), line("notes", .values(["Pine"]))])
}

@Test func aCalendarLevelsTagComesFirstAndAFieldTwoTagsGiveShowsOnceRequiredIfEitherRequiresIt() throws {
    let s = try snapshot(nodes: """
    "day":{"title":"Thursday, 8 October","created":\(made),"updated":\(made),"implied":["journal"],"tags":["client"],
           "fields":[{"field":"key:colour","values":["green"]}]}
    """)
    #expect(try lines("day", s) == [
        line("mood", .required),
        // #journal gives Stage first, and #client requires it.
        line("stage", .required),
        line("made", .time("2026-10-08T14:05")),
        line("touched", .time("2026-10-08T14:05")),
        line("budget", .required),
        // A field no tag gives comes after, in the node's order.
        line("key:colour", .values(["green"])),
    ])
}

@Test func aSnapshotFromBeforeTheTablesListsTheValuesTheNodeHolds() throws {
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"h","library":"h","calendar":"h","tags":"h","pinned":[]},"days":{},
     "tags":{"job":{"id":"t1"}},
     "fields":{"stage":{"name":"Stage","type":"free","multi":false},"made":{"name":"Started","type":"date","multi":false}},
     "nodes":{"h":{"title":"Home","created":0,"updated":0},
              "old":{"title":"Old","created":0,"updated":0,"tags":["job"],"fields":[{"field":"stage","values":["Done"]}]}}}
    """
    let s = try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
    #expect(try lines("old", s) == [line("stage", .values(["Done"]))])
    #expect(s.tags["job"]?.fields == nil)
    #expect(s.fields["made"]?.setBy == nil)
}

@Test func aRowWhoseTagGivesOnlyATimeAlephFillsInHasSomethingToOpen() throws {
    let s = try snapshot(nodes: """
    "plain":{"title":"Plain","created":\(made),"updated":\(made),"tags":["plain"]},
    "job":{"title":"A job","created":\(made),"updated":\(made),"tags":["job"],"hidden":["stage"]}
    """)
    #expect(Outline.hasContent(try #require(s.nodes["plain"]), in: s) == false)
    #expect(Outline.hasContent(try #require(s.nodes["job"]), in: s))
}

@Test func aTimeIsItsMinuteInThePhonesZone() {
    #expect(FieldTable.stamp(made, zone: utc) == "2026-10-08T14:05")
    #expect(FieldTable.stamp(made, zone: TimeZone(identifier: "Europe/Lisbon")!) == "2026-10-08T15:05")
    #expect(FieldTable.stamp(made, zone: TimeZone(identifier: "America/New_York")!) == "2026-10-08T10:05")
}
