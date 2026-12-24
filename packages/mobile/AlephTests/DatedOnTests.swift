import Foundation
import Testing
@testable import Aleph

// A Calendar day lists the nodes its Date values date on it, grouped by field, as the
// Mac's "Appears as" does (backlog #1800). Every name and date here is made up.

/// Fields `due` and `Start` (Date), `Made` (Date, filled in from the node's times) and `Note` (text).
/// The day 2026-10-20 has a node, `d20`; Home's rows hold every holder but `w`, which lives in a field.
private func snapshot() throws -> GraphSnapshot {
    func n(_ title: String, updated: Int = 0, extra: String = "") -> String {
        "{\"title\":\"\(title)\",\"created\":0,\"updated\":\(updated)\(extra)}"
    }
    func held(_ fields: [(String, [String])]) -> String {
        ",\"fields\":[" + fields.map { "{\"field\":\"\($0.0)\",\"values\":[\($0.1.map { "\"\($0)\"" }.joined(separator: ","))]}" }.joined(separator: ",") + "]"
    }
    func date(_ value: String) -> String { n("label", extra: ",\"date\":\"\(value)\"") }
    let rows = ["a", "b", "c", "e", "f", "t", "g", "h", "m", "x", "k", "o"].map { "{\"id\":\"\($0)\"}" }.joined(separator: ",")
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"","roots":{"home":"home","library":"home","calendar":"home","tags":"home","pinned":[]},
     "days":{"2026-10-20":"d20"},"tags":{},
     "fields":{"fdue":{"name":"due","type":"date","multi":true},"fstart":{"name":"Start","type":"date","multi":false},
               "fmade":{"name":"Made","type":"date","multi":false,"setBy":"created"},"fnote":{"name":"Note","type":"free","multi":false}},
     "nodes":{
      "home":\(n("Home", extra: ",\"rows\":[\(rows)]")),
      "d20":\(n("2026-10-20 Tuesday")),
      "a":\(n("Own block", updated: 10, extra: held([("fdue", ["va"])]))), "va":\(date("2026-10-20")),
      "b":\(n("Typed", updated: 20, extra: held([("fdue", ["2026-10-20"])]))),
      "c":\(n("Range", updated: 30, extra: held([("fstart", ["vc"])]))), "vc":\(date("2026-10-20/2026-10-21")),
      "e":\(n("Moment", updated: 40, extra: held([("fdue", ["ve"])]))), "ve":\(date("2026-10-20T14:00")),
      "f":\(n("Two fields", updated: 50, extra: held([("fdue", ["vf1"]), ("fstart", ["vf2"])]))),
      "vf1":\(date("2026-10-20T09:30")), "vf2":\(date("2026-10-20")),
      "t":\(n("Done task", updated: 60, extra: ",\"task\":\"done\"" + held([("fdue", ["vt"])]))), "vt":\(date("2026-10-20")),
      "g":\(n("Two days", updated: 70, extra: held([("fdue", ["vg1", "vg2"])]))), "vg1":\(date("2026-10-20")), "vg2":\(date("2026-10-22")),
      "h":\(n("Names the day", updated: 80, extra: held([("fdue", ["d20"])]))),
      "m":\(n("Filled in", updated: 90, extra: held([("fmade", ["2026-10-20"])]))),
      "x":\(n("Text field", updated: 100, extra: held([("fnote", ["2026-10-20"]), ("fdue", ["w"])]))),
      "w":\(n("Lives in a field", updated: 110, extra: held([("fdue", ["2026-10-20"])]))),
      "k":\(n("Twice on one day", updated: 5, extra: held([("fdue", ["vk1", "vk2"])]))), "vk1":\(date("2026-10-20")), "vk2":\(date("2026-10-20T18:00")),
      "o":\(n("Other text", updated: 120, extra: held([("fdue", ["soon"])])))}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

@Test func aDayListsTheNodesDatedOnItGroupedByFieldInTheMacsOrder() throws {
    let groups = DatedIndex(try snapshot()).groups(on: "2026-10-20")
    // "Start" sorts before "due" by code point, as the Mac's database sorts the names; the latest edit comes first.
    #expect(groups.map(\.name) == ["Start", "due"])
    #expect(groups[0].holders == ["f", "c"])
    // A Date value's own block, a typed date, a moment, a done task, a value naming the day, one of two days.
    #expect(groups[1].holders == ["h", "g", "t", "f", "e", "b", "a", "k"])
}

@Test func aRangeCountsOnEachDayItRunsOver() throws {
    let index = DatedIndex(try snapshot())
    #expect(index.groups(on: "2026-10-21") == [DatedGroup(name: "Start", holders: ["c"])])
    #expect(index.groups(on: "2026-10-19").isEmpty)
    #expect(!index.groups(on: "2026-10-22").contains { $0.holders.contains("c") })
}

@Test func aNodeDatedOnTwoDaysIsListedOnBoth() throws {
    let index = DatedIndex(try snapshot())
    #expect(index.groups(on: "2026-10-20").contains { $0.holders.contains("g") })
    #expect(index.groups(on: "2026-10-22") == [DatedGroup(name: "due", holders: ["g"])])
}

@Test func twoFieldsOnOneNodeListItInEachGroup() throws {
    let groups = DatedIndex(try snapshot()).groups(on: "2026-10-20")
    #expect(groups.filter { $0.holders.contains("f") }.map(\.name) == ["Start", "due"])
}

@Test func twoValuesOfOneFieldOnTheDayListTheNodeOnce() throws {
    let due = DatedIndex(try snapshot()).groups(on: "2026-10-20").first { $0.name == "due" }
    #expect(due?.holders.filter { $0 == "k" }.count == 1)
}

@Test func aFilledInFieldATextFieldAndANodeWithNoRowCountForNothing() throws {
    let listed = DatedIndex(try snapshot()).groups(on: "2026-10-20").flatMap(\.holders)
    #expect(!listed.contains("m"))
    #expect(!listed.contains("x"))
    #expect(!listed.contains("w"))
    #expect(!listed.contains("o"))
}

@Test func aValueReadsAsTheMacsIndexKeepsIt() throws {
    let s = try snapshot()
    #expect(DatedIndex.text(of: "va", in: s) == "2026-10-20")
    #expect(DatedIndex.text(of: "d20", in: s) == "2026-10-20 Tuesday")
    #expect(DatedIndex.text(of: "2026-10-20", in: s) == "2026-10-20")
}

@Test func aValuesSpanIsReadFromItsFirstTenCharactersAndTheTenAfterTheSlash() {
    func span(_ value: String) -> [String]? { DatedIndex.span(of: value).map { [$0.first, $0.last] } }
    #expect(span("2026-10-20") == ["2026-10-20", "2026-10-20"])
    #expect(span("2026-10-20T14:00") == ["2026-10-20", "2026-10-20"])
    #expect(span("2026-10-20 Tuesday") == ["2026-10-20", "2026-10-20"])
    #expect(span("2026-10-20T22:00/2026-10-21T01:00") == ["2026-10-20", "2026-10-21"])
    #expect(span("20 October") == nil)
    #expect(span("2026-1-20") == nil)
}

@Test func aValueNamingTheDayIsListedUnderItsFieldAlone() async throws {
    let derived = await Derived.of(try snapshot())
    let groups = derived.relations.groups(of: "d20", cameThrough: nil)
    #expect(groups.first { $0.title == "Mentioned in" }?.entries.contains { $0.node == "h" } != true)
    #expect(derived.dated.groups(on: "2026-10-20").first { $0.name == "due" }?.holders.contains("h") == true)
    // On the day's page, once, under its field.
    #expect(groups.filter { $0.entries.contains { $0.node == "h" } }.map(\.title) == ["Appears as Due"])
}

@Test func aGroupIsHeadedAsTheMacHeadsIt() {
    #expect(DatedIndex.heading("due") == "Appears as Due")
    #expect(DatedIndex.heading("due_date") == "Appears as Due Date")
    #expect(DatedIndex.heading("start--time  of day") == "Appears as Start Time Of Day")
}
