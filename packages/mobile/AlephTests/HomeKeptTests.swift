import Foundation
import Testing
@testable import Aleph

// The first screen's kept state (backlog #1887): the day the Calendar tile last showed, for each
// workspace, whether the fold is open, and the Properties list.

private func defaults() -> UserDefaults {
    let name = "aleph-home-kept-\(UUID().uuidString)"
    let d = UserDefaults(suiteName: name)!
    d.removePersistentDomain(forName: name)
    return d
}

@Test func theCalendarReturnsToTheLastDayForEachWorkspace() {
    let d = defaults()
    #expect(HomeKept(defaults: d).day(in: "/ws/one") == nil)
    HomeKept(defaults: d).keep(day: "2026-11-18", in: "/ws/one")
    HomeKept(defaults: d).keep(day: "2026-03-02", in: "/ws/two")
    // A new value made on the same store is the app after a relaunch.
    #expect(HomeKept(defaults: d).day(in: "/ws/one") == "2026-11-18")
    #expect(HomeKept(defaults: d).day(in: "/ws/two") == "2026-03-02")
    HomeKept(defaults: d).keep(day: "2026-11-19", in: "/ws/one")
    #expect(HomeKept(defaults: d).day(in: "/ws/one") == "2026-11-19")
    #expect(HomeKept(defaults: d).day(in: "/ws/two") == "2026-03-02")
}

@Test func theFoldIsShutUntilOpenedAndStaysSo() {
    let d = defaults()
    #expect(HomeKept(defaults: d).foldOpen == false)
    HomeKept(defaults: d).foldOpen = true
    #expect(HomeKept(defaults: d).foldOpen == true)
    HomeKept(defaults: d).foldOpen = false
    #expect(HomeKept(defaults: d).foldOpen == false)
}

@Test func propertiesListEachDefinitionByNameAndSkipsOneWithNoPage() throws {
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let data = try Data(contentsOf: root.appending(path: "shared/fixtures/snapshot.json"))
    let s = try JSONDecoder().decode(GraphSnapshot.self, from: data)
    let entries = PropertyList.entries(in: s)
    #expect(entries.map(\.name) == ["company", "due", "mood", "note", "rating", "site", "status", "topic", "total", "within"])
    // Each opens its page.
    #expect(entries.allSatisfy { s.nodes[$0.id] != nil })
    #expect(!entries.contains { $0.name == "nickname" })
}
