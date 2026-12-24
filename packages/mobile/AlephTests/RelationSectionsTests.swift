import Foundation
import Testing
@testable import Aleph

// What a page's relations draw (backlog #1801, step 5): which heading each group stands under, which folds start
// open, the words VoiceOver says for a fold, and the path above a row listed at one of its places.

private func group(_ title: String, _ kind: RelationIndex.Kind, _ ids: [String] = ["x"]) -> RelationIndex.Group {
    RelationIndex.Group(title: title, kind: kind, entries: ids.map { RelationIndex.Entry(node: $0) })
}

@Test func madeHereAndAnInverseNamesSectionsComeUnderRelationsTheRestUnderReferences() {
    let groups = [
        group("Made here", .madeHere), group("People", .named), group("Tagged with this", .tagged),
        group("Mentioned in", .mentioned), group("Appears as Owner", .appearsAs), group("Unlinked mentions", .unlinked),
    ]
    let split = RelationSections.split(groups)
    #expect(split.relations.map(\.title) == ["Made here", "People"])
    #expect(split.references.map(\.title) == ["Tagged with this", "Mentioned in", "Appears as Owner", "Unlinked mentions"])
}

@Test func aPageWithOnlyReferencesHasNoRelationsHeading() {
    let split = RelationSections.split([group("Mentioned in", .mentioned)])
    #expect(split.relations.isEmpty)
    #expect(split.references.count == 1)
}

@Test func everyFoldStartsOpenButUnlinkedMentions() {
    for kind in [RelationIndex.Kind.madeHere, .named, .tagged, .mentioned, .cloned, .appearsAs, .usedBy, .heldBy, .extendedBy] {
        #expect(RelationSections.startsOpen(kind))
    }
    #expect(!RelationSections.startsOpen(.unlinked))
}

@Test func aDaysDatedValuesAreSectionsAFieldInTheMacsWords() {
    let dated = RelationSections.dated([DatedGroup(name: "due", holders: ["a", "b"])])
    #expect(dated.map(\.title) == [DatedIndex.heading("due")])
    #expect(dated.first?.kind == .appearsAs)
    #expect(dated.first?.entries.map(\.node) == ["a", "b"])
}

@Test func aFoldIsSaidWithItsCountAndItsStateIsItsValue() {
    #expect(Spoken.fold(title: "Mentioned in", count: 3) == "Mentioned in, 3")
    #expect(Spoken.value(task: nil, open: true) == "Expanded")
    #expect(Spoken.value(task: nil, open: false) == "Collapsed")
}

private let ROOT = "00000000-0000-0000-0000-000000000001"
private let HOME = "00000000-0000-0000-0000-000000000008"
private let LIBRARY = "00000000-0000-0000-0000-000000000002"
private let CALENDAR = "00000000-0000-0000-0000-000000000003"
private let TAGS = "00000000-0000-0000-0000-000000000004"

private func node(_ title: String, created: Double = 0, rows: [String] = []) -> SnapshotNode {
    SnapshotNode(
        title: title, runs: nil, kind: nil, note: nil, task: nil, closedAt: nil, created: created, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: rows.map { Row(id: $0, clone: nil) }, results: nil, orphan: nil
    )
}

/// A row, `shared`, that two pages hold: the older page's path is what its own path takes, the other's is
/// what a list of that place shows.
private let shared: SearchIndex = {
    let nodes: [String: SnapshotNode] = [
        ROOT: node("Root", rows: [HOME, LIBRARY, CALENDAR, TAGS]),
        HOME: node("Notebook", rows: ["older", "newer"]),
        LIBRARY: node("Library", rows: ["shared"]), TAGS: node("Tags"), CALENDAR: node("Calendar"),
        "older": node("Older page", created: 1, rows: ["shared"]),
        "newer": node("Newer page", created: 2, rows: ["shared"]),
        "shared": node("A shared row"),
    ]
    let s = GraphSnapshot(
        version: 1, writtenAt: 0, orgSha256: "", resultsSha256: "",
        roots: Roots(home: HOME, library: LIBRARY, calendar: CALENDAR, tags: TAGS, pinned: []),
        days: [:], tags: [:], fields: [:], nodes: nodes
    )
    return SearchIndex.build(s)
}()

@Test func aRowListedAtAPlaceShowsThatPlacesPath() {
    #expect(shared.crumbItems(of: "shared")?.map(\.label) == ["Notebook", "Older page"])
    #expect(shared.crumbItems(of: "shared", through: "older")?.map(\.label) == ["Notebook", "Older page"])
    #expect(shared.crumbItems(of: "shared", through: "newer")?.map(\.label) == ["Notebook", "Newer page"])
    #expect(shared.crumbItems(of: "shared", through: "newer")?.map(\.id) == [HOME, "newer"])
}

@Test func aRowListedAtTheTopOfTheNotebookShowsTheNotebookAlone() {
    #expect(shared.crumbItems(of: "older", through: HOME)?.map(\.label) == ["Notebook"])
}

@Test func aRowListedAtTheLibraryAloneShowsNoPath() {
    #expect(shared.crumbItems(of: "shared", through: LIBRARY) == nil)
}

@MainActor @Test func aPagesPictureListIsNotWorkedOutUntilOneIsShown() {
    var asked = 0
    let list = { () -> [URL] in asked += 1; return [URL(filePath: "/a.png"), URL(filePath: "/b.png")] }
    #expect(PicturesFullScreen.items(shown: nil, urls: list).isEmpty)
    #expect(asked == 0)
    #expect(PicturesFullScreen.items(shown: URL(filePath: "/b.png"), urls: list).count == 2)
    // A picture that isn't one of the page's, a PDF for one, shows alone.
    #expect(PicturesFullScreen.items(shown: URL(filePath: "/c.pdf"), urls: list) == [URL(filePath: "/c.pdf")])
}
