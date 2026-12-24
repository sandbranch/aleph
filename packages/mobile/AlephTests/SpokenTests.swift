import Foundation
import Testing
@testable import Aleph

// What VoiceOver says for a row, a page's title, a picture and a card
// (backlog #1805): a row is one element whose label is its text as a person
// reads it, its kind said once, its tags as words, its count, its search's
// values and its note; its value is a task's state and whether its rows show.

private let fixture: GraphSnapshot = {
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let data = try! Data(contentsOf: root.appending(path: "shared/fixtures/snapshot.json"))
    return try! JSONDecoder().decode(GraphSnapshot.self, from: data)
}()

private func id(titled title: String) -> String {
    fixture.nodes.first { $0.value.title == title }!.key
}

private func node(_ title: String, kind: String? = nil, task: String? = nil, tags: [String]? = nil, note: String? = nil) -> SnapshotNode {
    SnapshotNode(
        title: title, runs: nil, kind: kind, note: note, task: task, closedAt: nil, created: 0, updated: 0,
        tags: tags, aliases: nil, fields: nil, rows: nil, results: nil, orphan: nil
    )
}

/// A row of runs, as the snapshot writes them: `SnapshotRun` decodes alone.
private func row(_ runs: [[String: String]]) throws -> SnapshotNode {
    let decoded = try JSONDecoder().decode([SnapshotRun].self, from: try JSONSerialization.data(withJSONObject: runs))
    return SnapshotNode(
        title: decoded.map(\.s).joined(), runs: decoded, kind: nil, note: nil, task: nil, closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: nil, results: nil, orphan: nil
    )
}

@Test func tagsAreSaidAsWordsInTheGuidesList() {
    #expect(Spoken.tags(["errand"]) == "tagged errand")
    #expect(Spoken.tags(["errand", "home"]) == "tagged errand and home")
    #expect(Spoken.tags(["errand", "home", "work"]) == "tagged errand, home and work")
    // A name in Org form reads as its chip shows it.
    #expect(Spoken.tags(["reading_list"]) == "tagged reading list")
    #expect(Spoken.tags([]) == nil)
    #expect(Spoken.tags(nil) == nil)
}

@Test func aTaggedRowSaysNoChipGlyphs() {
    // The fixture's done task tagged #task: its text, then its tag as a word, with none of the chip's private-use glyphs.
    let thing = fixture.nodes[id(titled: "Write the thing")]!
    let label = Spoken.label(text: Spoken.text(of: thing), tags: thing.tags)
    #expect(label == "Write the thing, tagged task")
    #expect(!label.unicodeScalars.contains { (0xE000...0xF8FF).contains($0.value) })
    #expect(Spoken.value(task: thing.task, open: nil) == "Done")
}

@Test func aRowsLabelHasItsPartsInReadingOrder() {
    let label = Spoken.label(
        text: "Weekly review", kind: "search node", tags: ["review"], count: TaskCount(done: 2, total: 5),
        details: "Monday", note: "Every Friday afternoon."
    )
    #expect(label == "Weekly review, search node, tagged review, 2 of 5 tasks done, Monday, Every Friday afternoon.")
    // What a row hasn't got is left out, with its comma.
    #expect(Spoken.label(text: "Buy milk", tags: nil, details: "", note: "  ") == "Buy milk")
    #expect(Spoken.count(TaskCount(done: 0, total: 1)) == "0 of 1 task done")
}

@Test func aRowsValueIsItsTaskThenWhetherItsRowsShow() {
    #expect(Spoken.value(task: "done", open: nil) == "Done")
    #expect(Spoken.value(task: "todo", open: nil) == "Not done")
    #expect(Spoken.value(task: "todo", open: false) == "Not done, Collapsed")
    #expect(Spoken.value(task: nil, open: true) == "Expanded")
    #expect(Spoken.value(task: nil, open: nil) == "")
}

@Test func theBulletsKindIsSaidOnce() {
    #expect(Spoken.kind(.search) == "search node")
    #expect(Spoken.kind(.tag) == "tag")
    #expect(Spoken.kind(.field(type: "date")) == "property")
    #expect(Spoken.kind(.formula) == "formula")
    #expect(Spoken.kind(.diamond) == "clone")
    #expect(Spoken.kind(.cycle) == "appears above")
    #expect(Spoken.kind(.dot) == nil)
    #expect(Spoken.kind(.pending) == nil)
    #expect(Spoken.kind(.value) == nil)
}

@Test func aRowsTextReadsAsItShows() throws {
    // Runs with a link, code and a web link read as their text, the links each an action.
    let lunch = fixture.nodes[id(titled: "Lunch with Ana")]!
    #expect(Spoken.text(of: lunch) == "Lunch with Ana")
    #expect(Spoken.links(of: lunch).map(\.name) == ["Open Ana"])
    #expect(Spoken.links(of: lunch).first?.url == RowText.url(of: id(titled: "Ana")))
    // A web link opens its address; a link to one target twice is one action.
    let twice = try row([
        ["t": "web", "s": "the guide", "href": "https://example.org/guide"], ["t": "text", "s": " and "],
        ["t": "link", "s": "Ana", "id": "n1"], ["t": "text", "s": ", "], ["t": "link", "s": "Ana", "id": "n1"],
    ])
    #expect(Spoken.text(of: twice) == "the guide and Ana, Ana")
    #expect(Spoken.links(of: twice).map(\.name) == ["Open the guide", "Open Ana"])
    #expect(Spoken.links(of: twice).first?.url == URL(string: "https://example.org/guide"))
}

@Test func aRowsTextLeavesItsIconOutAndNamesWhatTheMacNames() {
    var book = node("Reading list")
    book.icon = "📚"
    #expect(Spoken.text(of: book) == "Reading list")
    // A tag's own row by its name, `_` as a space; a Calendar node by the name the Mac gives it.
    #expect(Spoken.text(of: node("reading_list"), isTag: true) == "reading list")
    #expect(Spoken.text(of: node("2026-10-20 Tuesday"), calendarName: "Tuesday, 20 October") == "Tuesday, 20 October")
    // A code block reads its code.
    #expect(Spoken.text(of: fixture.nodes[id(titled: "echo one")]!) == "echo one\necho two")
}

@Test func aFormulaRowReadsItsNameAndValueOrItsError() {
    var total = node("Total =SUM(ABOVE)", kind: "formula")
    total.formula = SnapshotFormula(name: "Total", value: "965", error: nil)
    #expect(Spoken.text(of: total) == "Total, 965")
    var loop = node("=1/0", kind: "formula")
    loop.formula = SnapshotFormula(name: nil, value: nil, error: .init(token: "#DIV/0!", words: "This formula divides by zero."))
    #expect(Spoken.text(of: loop) == "#DIV/0!, This formula divides by zero.")
}

@Test func picturesAndCardsSayWhatTheyShow() {
    // A file by the name the row's text gives it, or its file's name, with no extension:
    // the audit finds "beach.png" no human-readable label.
    #expect(Spoken.fileName("beach.jpg", path: "assets/beach-1.jpg") == "beach")
    #expect(Spoken.fileName(" ", path: "assets/beach-1.jpg") == "beach-1")
    #expect(Spoken.fileName("Summer holiday", path: "assets/beach-1.jpg") == "Summer holiday")
    #expect(Spoken.fileName(".png", path: "assets/.png") == ".png")
    #expect(Spoken.figure(.picture, name: "beach") == "beach")
    #expect(Spoken.figure(.video, name: "clip", length: "0:12") == "clip, video, 0:12")
    #expect(Spoken.figure(.video, name: "clip") == "clip, video")
    #expect(Spoken.figure(.pdf, name: "report") == "report, PDF")
    // A web link's card: the page's title and its site; a page behind a sign-in, its site.
    #expect(Spoken.card(href: "https://www.example.org/a", page: LinkPreview(title: "Notes on gardens", siteName: "Example Journal")) == "Notes on gardens, Example Journal")
    #expect(Spoken.card(href: "https://www.example.org/a", page: LinkPreview()) == "example.org")
    #expect(Spoken.keptPage(title: "Notes on gardens", site: "example.org") == "Notes on gardens, example.org, local copy")
    #expect(Spoken.keptPage(title: "Notes on gardens", site: nil) == "Notes on gardens, local copy")
}
