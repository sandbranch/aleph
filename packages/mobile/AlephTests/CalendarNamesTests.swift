import Foundation
import Testing
@testable import Aleph

// A Calendar node named as the Mac names it (`calendarLabel`), and the path above a page
// (the Mac's breadcrumb trail), over a small graph built here.

private let now = DateComponents(calendar: .init(identifier: .gregorian), year: 2026, month: 12, day: 23).date!

private func name(_ level: CalendarNames.Level, _ text: String) -> String? {
    CalendarNames.entry(level, text, now: now)?.name
}

@Test func aYearReadsAsItsNumber() {
    #expect(name(.year, "2026") == "2026")
    #expect(name(.year, "2026-11") == nil)
    #expect(name(.year, "Projects") == nil)
}

@Test func aMonthReadsAsItsNameWhateverTheWordAfterTheDate() {
    #expect(name(.month, "2026-11 November") == "November")
    #expect(name(.month, "2026-09 setembro") == "September")
    #expect(name(.month, "2026-13 Month") == nil)
    #expect(name(.month, "2026-11") == nil)
}

@Test func aDayReadsWithItsWeekdayAndNamesItsYearOnlyWhenItIsAnotherOne() {
    #expect(name(.day, "2026-11-19 Thursday") == "Thursday, 19 November")
    // The weekday is the date's, not the word typed.
    #expect(name(.day, "2026-11-19 Monday") == "Thursday, 19 November")
    #expect(name(.day, "2012-12-27 Thursday") == "Thursday, 27 December 2012")
    #expect(CalendarNames.entry(.day, "2012-12-27 Thursday", now: now)?.bare == "Thursday, 27 December")
    #expect(name(.day, "2026-02-30 Monday") == nil)
    #expect(CalendarNames.day(2026, 11, 19, now: now) == "Thursday, 19 November")
}

private let ROOT = "00000000-0000-0000-0000-000000000001"
private let HOME = "00000000-0000-0000-0000-000000000008"
private let LIBRARY = "00000000-0000-0000-0000-000000000002"
private let CALENDAR = "00000000-0000-0000-0000-000000000003"
private let TAGS = "00000000-0000-0000-0000-000000000004"

private func node(_ title: String, rows: [String] = []) -> SnapshotNode {
    SnapshotNode(
        title: title, runs: nil, kind: nil, note: nil, task: nil, closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: rows.map { Row(id: $0, clone: nil) }, results: nil, orphan: nil
    )
}

private let graph: GraphSnapshot = {
    let year = Calendar(identifier: .gregorian).component(.year, from: .now)
    let heading = String(format: "%04d-%02d-%02d", year, 3, 4)
    let nodes: [String: SnapshotNode] = [
        ROOT: node("Root", rows: [HOME, LIBRARY, CALENDAR, TAGS]),
        HOME: node("Notebook", rows: ["a"]),
        LIBRARY: node("Library"), TAGS: node("Tags"),
        "a": node("Alpha", rows: ["b"]), "b": node("Beta", rows: ["c"]), "c": node("Gamma", rows: ["d"]),
        "d": node("Delta that is rather a long title", rows: ["e"]), "e": node("Epsilon"),
        CALENDAR: node("Calendar", rows: ["y12", "yNow"]),
        "y12": node("2012", rows: ["m12"]), "m12": node("2012-12 December", rows: ["d12"]),
        "d12": node("2012-12-27 Thursday", rows: ["r12"]), "r12": node("A row on an old day"),
        "yNow": node(String(year), rows: ["mNow"]), "mNow": node(String(format: "%04d-03 March", year), rows: ["dNow"]),
        "dNow": node("\(heading) Monday"),
    ]
    return GraphSnapshot(
        version: 1, writtenAt: 0, orgSha256: "", resultsSha256: "",
        roots: Roots(home: HOME, library: LIBRARY, calendar: CALENDAR, tags: TAGS, pinned: []),
        days: ["2012-12-27": "d12", heading: "dNow"], tags: [:], fields: [:], nodes: nodes
    )
}()

private let index = SearchIndex.build(graph)

private func labels(_ id: String, trail: Bool = true) -> [String]? {
    index.crumbItems(of: id, trail: trail)?.map(\.label)
}

@Test func theGraphNamesItsCalendarNodesWhereTheySit() {
    let names = CalendarNames.entries(in: graph, now: now)
    #expect(names["y12"]?.name == "2012")
    #expect(names["m12"]?.name == "December")
    #expect(names["d12"]?.name == "Thursday, 27 December 2012")
    // A node outside Calendar keeps its text, whatever it looks like.
    #expect(names["a"] == nil)
    #expect(names[CALENDAR] == nil)
}

@Test func aDeepNodesPathRunsFromTheTopWithEachCrumbOpeningItsNode() {
    #expect(labels("e") == ["Notebook", "Alpha", "Beta", "Gamma", "Delta that is rather a long title"])
    #expect(index.crumbItems(of: "e")?.map(\.id) == [HOME, "a", "b", "c", "d"])
    // A page at the top of the Notebook shows the Notebook alone; the Notebook itself none.
    #expect(labels("a") == ["Notebook"])
    #expect(labels(HOME) == nil)
}

@Test func aLongPathKeepsItsFirstCrumbAndFoldsTheMiddle() {
    let crumbs = index.crumbItems(of: "e")!
    #expect(PagePath.folds(of: crumbs.count) == [4, 3, 2])
    let two = PagePath.split(crumbs, kept: 2)
    #expect(two.first.label == "Notebook")
    #expect(two.folded.map(\.label) == ["Alpha", "Beta"])
    #expect(two.last.map(\.label) == ["Gamma", "Delta that is rather a long title"])
    let all = PagePath.split(crumbs, kept: 4)
    #expect(all.folded.isEmpty)
    #expect(all.last.count == 4)
    #expect(PagePath.folds(of: 1) == [0])
    #expect(PagePath.folds(of: 2) == [1])
}

@Test func aDaysPathNamesCalendarItsYearAndItsMonthTheWayTheMacDoes() {
    #expect(labels("d12") == ["Calendar", "2012", "December"])
    #expect(labels("dNow") == ["Calendar", "\(Calendar(identifier: .gregorian).component(.year, from: .now))", "March"])
    // A row under a day: the day follows its year's crumb with no year of its own, but a search's path (not a trail) names it.
    #expect(labels("r12") == ["Calendar", "2012", "December", "Thursday, 27 December"])
    #expect(labels("r12", trail: false) == ["Calendar", "2012", "December", "Thursday, 27 December 2012"])
}
