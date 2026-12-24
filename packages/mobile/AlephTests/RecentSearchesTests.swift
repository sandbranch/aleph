import Foundation
import Testing
@testable import Aleph

// Search's recent searches (backlog #1890), held to the Mac's rule (`packages/desktop/src/lib/recent-searches.ts`):
// a search counts once one of its results opens, a search run again moves to the top, the last 50 are kept,
// per workspace, in the phone's own settings.

/// A store on settings of its own, emptied when the test ends.
private func withSettings(_ body: (UserDefaults) throws -> Void) rethrows {
    let name = "recent-searches-tests-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: name)!
    defer { defaults.removePersistentDomain(forName: name) }
    try body(defaults)
}

private let orchard = URL(fileURLWithPath: "/workspaces/orchard", isDirectory: true)
private let kitchen = URL(fileURLWithPath: "/workspaces/kitchen", isDirectory: true)

@Test func aSearchCountsTrimmedAndAtTheTop() {
    #expect(RecentSearches.remembering("  pear tree ", in: ["fig"]) == ["pear tree", "fig"])
}

@Test func nothingTypedCountsForNothing() {
    #expect(RecentSearches.remembering("", in: ["fig"]) == ["fig"])
    #expect(RecentSearches.remembering(" \n ", in: []) == [])
}

@Test func aSearchRunAgainMovesToTheTopOnce() {
    #expect(RecentSearches.remembering("fig", in: ["pear", "fig", "plum"]) == ["fig", "pear", "plum"])
    // As on the Mac, the words are compared as typed: another case is another search.
    #expect(RecentSearches.remembering("Fig", in: ["fig"]) == ["Fig", "fig"])
}

@Test func theLastFiftyAreKept() {
    let fifty = (1...50).map { "search \($0)" }
    let next = RecentSearches.remembering("quince", in: fifty)
    #expect(next.count == 50)
    #expect(next.first == "quince")
    #expect(next.last == "search 49")
}

@Test func whatTheSettingsHoldIsReadAsAList() {
    #expect(RecentSearches.read(nil) == [])
    #expect(RecentSearches.read(["pear", 3, "  ", "fig"]) == ["pear", "fig"])
    #expect(RecentSearches.read(["pear", "fig", "pear"]) == ["pear", "fig"])
    #expect(RecentSearches.read((1...60).map { "search \($0)" }).count == 50)
}

@Test func aSearchCountsOnceOneOfItsResultsOpens() {
    withSettings { defaults in
        let nav = Navigator(recent: RecentSearches(defaults: defaults))
        nav.recent.show(orchard)
        nav.path = [.today]
        // Typed, with its results shown, and nothing opened: not yet.
        nav.query = "pear"
        nav.searchShown = true
        #expect(nav.recent.list == [])
        // A result opens: it counts.
        nav.open("result")
        #expect(nav.recent.list == ["pear"])
        #expect(nav.path == [.today, .node("result")])
        // A page opened with no search up counts nothing.
        nav.searchShown = false
        nav.query = "quince"
        nav.open("row")
        #expect(nav.recent.list == ["pear"])
    }
}

@Test func eachWorkspaceKeepsItsOwnAndARelaunchFindsThem() {
    withSettings { defaults in
        let recent = RecentSearches(defaults: defaults)
        recent.show(orchard)
        recent.remember("pear")
        recent.remember("quince")
        recent.show(kitchen)
        #expect(recent.list == [])
        recent.remember("bread")
        recent.show(orchard)
        #expect(recent.list == ["quince", "pear"])

        let relaunched = RecentSearches(defaults: defaults)
        relaunched.show(orchard)
        #expect(relaunched.list == ["quince", "pear"])
        relaunched.show(kitchen)
        #expect(relaunched.list == ["bread"])
        relaunched.show(nil)
        #expect(relaunched.list == [])
    }
}

@Test func aSwipeTakesOneAwayAndClearTakesAll() {
    withSettings { defaults in
        let recent = RecentSearches(defaults: defaults)
        recent.show(orchard)
        for q in ["pear", "quince", "fig"] { recent.remember(q) }
        recent.forget("quince")
        #expect(recent.list == ["fig", "pear"])
        let relaunched = RecentSearches(defaults: defaults)
        relaunched.show(orchard)
        #expect(relaunched.list == ["fig", "pear"])
        relaunched.clear()
        #expect(relaunched.list == [])
        let again = RecentSearches(defaults: defaults)
        again.show(orchard)
        #expect(again.list == [])
    }
}

@Test func aFolderIsFoundByItsPathWhicheverWayItIsWritten() {
    let plain = URL(fileURLWithPath: "/workspaces/orchard")
    let roundabout = URL(fileURLWithPath: "/workspaces/kitchen/../orchard/")
    #expect(RecentSearches.key(plain) == RecentSearches.key(roundabout))
    #expect(RecentSearches.key(plain) != RecentSearches.key(kitchen))
}
