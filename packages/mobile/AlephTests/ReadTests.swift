import Foundation
import Testing
@testable import Aleph

// Reading a snapshot the phone partly doesn't know, saying plainly when it can't,
// and reading again only when the snapshot changed (backlog #1808).

private func node(_ json: String) throws -> SnapshotNode {
    try JSONDecoder().decode(SnapshotNode.self, from: Data(json.utf8))
}

private func snapshotJSON(writtenAt: Double = 0, version: Int = 1, nodes: String = #""h":{"title":"Home","created":0,"updated":0}"#, extra: String = "") -> String {
    """
    {"version":\(version),"writtenAt":\(writtenAt),"orgSha256":"","resultsSha256":"",
     "roots":{"home":"h","library":"h","calendar":"h","tags":"h","pinned":[]},
     "days":{},"tags":{},"fields":{},"nodes":{\(nodes)}\(extra)}
    """
}

private func decode(_ json: String) throws -> GraphSnapshot {
    try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

// MARK: What the format lets grow

@Test func aRunOfAKindThePhoneDoesntKnowReadsAsText() throws {
    let n = try node(#"""
    {"title":"Call #ana today","created":0,"updated":0,"runs":[
      {"t":"text","s":"Call "},{"t":"mention","s":"#ana","who":"a1"},{"t":"text","s":" today","em":["bold"]}]}
    """#)
    let runs = try #require(n.runs)
    #expect(runs.map(\.s) == ["Call ", "#ana", " today"])
    #expect(runs.map(\.kind) == [.text, .text, .text])
    #expect(runs[2].em == ["bold"])
}

@Test func aRunMissingAKeyItsKindNeedsLeavesTheNodeItsTitle() throws {
    // A link's `id` is required: the runs go, and the row draws its plain text.
    let n = try node(#"{"title":"See Ana","created":0,"updated":0,"runs":[{"t":"text","s":"See "},{"t":"link","s":"Ana"}]}"#)
    #expect(n.runs == nil)
    #expect(n.title == "See Ana")
}

@Test func aNodeOfAKindThePhoneDoesntKnowReadsAsAPlainNode() throws {
    #expect(try node(#"{"title":"Board","created":0,"updated":0,"kind":"kanban"}"#).kind == nil)
    #expect(try node(#"{"title":"Board","created":0,"updated":0,"kind":3}"#).kind == nil)
    #expect(try node(#"{"title":"Open","created":0,"updated":0,"kind":"search"}"#).kind == "search")
}

@Test func aFieldOfATypeThePhoneDoesntKnowReadsAsFree() throws {
    let field = try JSONDecoder().decode(Field.self, from: Data(#"{"name":"Price","type":"money","multi":false}"#.utf8))
    #expect(field.type == "free")
    let due = try JSONDecoder().decode(Field.self, from: Data(#"{"name":"Due","type":"date","multi":false}"#.utf8))
    #expect(due.type == "date")
}

@Test func anOptionalKeyInAnotherShapeIsDroppedAndTheRestKept() throws {
    let s = try decode(snapshotJSON(
        nodes: #"""
        "h":{"title":"Home","created":0,"updated":0},
        "n":{"title":"Kept","created":1,"updated":2,"note":"a note","icon":5,"tags":"book","task":["todo"],
             "rows":[{"id":3}],"formula":{"name":"Rent","value":800},"layout":{"as":"cards"}}
        """#,
        extra: #","siteIcons":[1,2],"linkPreviews":{"https://example.org/":{"title":3,"siteName":"Example"}}"#
    ))
    let n = try #require(s.nodes["n"])
    #expect(n.title == "Kept" && n.created == 1 && n.updated == 2 && n.note == "a note")
    #expect(n.icon == nil && n.tags == nil && n.task == nil && n.rows == nil && n.layout == nil)
    // The formula's own optional keys: the value in another shape goes, its name stays.
    #expect(n.formula == SnapshotFormula(name: "Rent", value: nil, error: nil))
    #expect(s.siteIcons == nil)
    #expect(s.linkPreviews?["https://example.org/"] == LinkPreview(title: nil, siteName: "Example"))
}

@Test func aHoldersSectionANodesPlacesAndAPlacesCoordinatesReadAsAbsentInAnotherShape() throws {
    // The two keys a page's relations read (backlog #1801): a section names a heading, and places are ids.
    let n = try node(#"""
    {"title":"Kept","created":0,"updated":0,"places":["p1","p2"],
     "fields":[{"field":"f","values":["a"],"section":"Notes on it"},{"field":"g","values":["b"],"section":7},{"field":"h","values":["c"],"section":""}]}
    """#)
    #expect(n.places == ["p1", "p2"])
    #expect(n.fields?.map(\.section) == ["Notes on it", nil, nil])
    #expect(n.fields?.map(\.values) == [["a"], ["b"], ["c"]])
    let odd = try node(#"{"title":"Odd","created":0,"updated":0,"places":"p1","fields":[{"field":"f","values":["a"]}]}"#)
    #expect(odd.places == nil)
    // A place's coordinates: a latitude and a longitude in range, or none.
    #expect(try node(#"{"title":"Park","created":0,"updated":0,"coordinates":[38.7,-9.1]}"#).coordinates == [38.7, -9.1])
    for wrong in [#"[91,0]"#, #"[0,-181]"#, #"[38.7]"#, #""38.7,-9.1""#] {
        #expect(try node(#"{"title":"Park","created":0,"updated":0,"coordinates":"# + wrong + "}").coordinates == nil)
    }
    #expect(odd.fields?.first?.section == nil)
}

@Test func aRequiredKeyStaysStrict() {
    // A node with no `title`: the snapshot isn't read.
    #expect(throws: DecodingError.self) { try decode(snapshotJSON(nodes: #""h":{"created":0,"updated":0}"#)) }
    // A field with no `type`, a tag with no `id`.
    #expect(throws: DecodingError.self) { try JSONDecoder().decode(Field.self, from: Data(#"{"name":"Due","multi":false}"#.utf8)) }
    #expect(throws: DecodingError.self) { try JSONDecoder().decode(Aleph.Tag.self, from: Data(#"{"color":"teal"}"#.utf8)) }
}

/// The names of a value's properties.
private func properties(_ value: Any) -> Set<String> {
    Set(Mirror(reflecting: value).children.compactMap(\.label))
}

private func keys<K: CodingKey & CaseIterable>(_: K.Type) -> Set<String> {
    Set(K.allCases.map(\.stringValue))
}

@Test func eachSnapshotStructReadsAKeyForEveryProperty() throws {
    func one<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }
    // A property added without its key would be left unread; a key without its property, read for nothing.
    #expect(properties(try decode(snapshotJSON())) == keys(GraphSnapshot.CodingKeys.self))
    #expect(properties(try one(Aleph.Tag.self, #"{"id":"t"}"#)) == keys(Aleph.Tag.CodingKeys.self))
    #expect(properties(try one(TagField.self, #"{"field":"f"}"#)) == keys(TagField.CodingKeys.self))
    #expect(properties(try one(Field.self, #"{"name":"n","type":"free","multi":false}"#)) == keys(Field.CodingKeys.self))
    #expect(properties(try node(#"{"title":"x","created":0,"updated":0}"#)) == keys(SnapshotNode.CodingKeys.self))
    #expect(properties(try one(LinkPreview.self, "{}")) == keys(LinkPreview.CodingKeys.self))
    #expect(properties(try one(CalendarTags.self, "{}")) == keys(CalendarTags.CodingKeys.self))
    #expect(properties(try one(SnapshotCards.self, "{}")) == keys(SnapshotCards.CodingKeys.self))
    #expect(properties(try one(SnapshotView.self, "{}")) == keys(SnapshotView.CodingKeys.self))
    #expect(properties(try one(SnapshotView.Sort.self, #"{"by":"text"}"#)) == keys(SnapshotView.Sort.CodingKeys.self))
    #expect(properties(try one(SnapshotFormula.self, "{}")) == keys(SnapshotFormula.CodingKeys.self))
    #expect(properties(try one(SnapshotFilter.self, #"{"matched":0,"total":0,"shown":{}}"#)) == keys(SnapshotFilter.CodingKeys.self))
    #expect(properties(try one(Row.self, #"{"id":"r"}"#)) == keys(Row.CodingKeys.self))
    #expect(properties(try one(FieldValues.self, #"{"field":"f","values":[]}"#)) == keys(FieldValues.CodingKeys.self))
    // The structs decoded as Swift writes it hold no optional key, which it would read strictly.
    for value: Any in [
        try one(Roots.self, #"{"home":"h","library":"h","calendar":"h","tags":"h","pinned":[]}"#),
        try one(SnapshotFormula.FormulaError.self, ##"{"token":"#REF!","words":"w"}"##),
    ] {
        let optional = Mirror(reflecting: value).children.filter { Mirror(reflecting: $0.value).displayStyle == .optional }
        #expect(optional.isEmpty, "\(type(of: value)): give it an init(from:) in SnapshotDecoding.swift")
    }
}

// MARK: The version

@Test func aNewerVersionIsRefusedBeforeAnythingElseIsRead() throws {
    // Its other keys broken too: the version speaks first.
    #expect(throws: SnapshotError.newer(version: 2)) { try decode(#"{"version":2,"writtenAt":"soon"}"#) }
    #expect(throws: SnapshotError.newer(version: 2)) { try decode(snapshotJSON(version: 2)) }
    #expect(throws: DecodingError.self) { try decode(snapshotJSON(version: 0)) }
    #expect(try decode(snapshotJSON(version: 1)).version == 1)
}

// MARK: The words

@Test func aFailedReadSaysWhatHappenedAndWhatToDoInPlainWords() {
    let all: [SnapshotError] = [.missing, .unreadable("NSCocoaErrorDomain 257"), .undecodable("keyNotFound(CodingKeys…)"), .newer(version: 2)]
    for error in all {
        let words = ReadWords.title(error) + " " + ReadWords.sentence(error)
        for code in ["Error", "Coding", "keyNotFound", "Domain", "snapshot", "{", "version 2"] {
            #expect(!words.contains(code), "\(error.detail): \(words)")
        }
        #expect(ReadWords.sentence(error).hasSuffix("."))
    }
    #expect(ReadWords.title(.undecodable("x")) == "Couldn’t read the workspace")
    #expect(ReadWords.sentence(.undecodable("x")) == "Aleph couldn’t read what the Mac last saved for this iPhone. Make any change in Aleph on the Mac, and this iPhone reads the workspace again once it arrives.")
    #expect(ReadWords.title(.newer(version: 2)) == "Update Aleph on this iPhone")
    #expect(ReadWords.sentence(.newer(version: 2)) == "This workspace was saved by a newer Aleph on the Mac. Update Aleph on this iPhone to open it.")
    #expect(!ReadWords.canTryAgain(.newer(version: 2)))
    #expect(ReadWords.canTryAgain(.undecodable("x")))
}

@Test func aBrokenFileReadsAsUndecodableAndANewerOneAsNewer() async throws {
    let folder = try temporaryWorkspace()
    defer { try? FileManager.default.removeItem(at: folder) }
    try write(String(snapshotJSON().prefix(80)), in: folder)
    await #expect(throws: SnapshotError.self) { try await SnapshotReader.read(folder: folder) }
    do {
        _ = try await SnapshotReader.read(folder: folder)
    } catch {
        guard case .undecodable = error else { Issue.record("\(error)"); return }
    }
    try write(snapshotJSON(version: 3), in: folder)
    await #expect(throws: SnapshotError.newer(version: 3)) { try await SnapshotReader.read(folder: folder) }
}

private let lisbon = TimeZone(identifier: "Europe/Lisbon")!
private let british = Locale(identifier: "en_GB")

private func at(_ s: String) -> Date { ISO8601DateFormatter().date(from: s)! }

@Test func theQuietLineSaysHowOldThePageIsAndWhy() {
    let now = at("2026-12-23T10:00:00Z")
    func line(_ stale: Staleness, _ written: String) -> String {
        ReadWords.line(stale, written: at(written), now: now, locale: british, timeZone: lisbon)
    }
    #expect(line(.failed(.undecodable("x")), "2026-12-23T09:12:00Z") == "This is the workspace as of 09:12. Aleph couldn’t read the Mac’s later changes, and tries again when the Mac next saves.")
    #expect(line(.failed(.newer(version: 2)), "2026-12-22T18:02:00Z") == "This is the workspace as of yesterday at 18:02. Update Aleph on this iPhone to see the Mac’s later changes.")
    #expect(line(.stopped(limit: 400_000), "2026-12-18T18:02:00Z") == "This is the workspace as of Friday, 18 December at 18:02, before it grew past 400,000 nodes, the most this iPhone reads.")
    #expect(line(.old, "2025-12-19T08:30:00Z") == "This is the workspace as of Friday, 19 December 2025 at 08:30, when Aleph on the Mac saved it.")
    func short(_ stale: Staleness, _ written: String) -> String {
        ReadWords.shortLine(stale, written: at(written), now: now, locale: british, timeZone: lisbon)
    }
    #expect(short(.failed(.undecodable("x")), "2026-12-23T09:12:00Z") == "As of 09:12. Aleph couldn’t read later changes.")
    #expect(short(.failed(.newer(version: 2)), "2026-12-22T18:02:00Z") == "As of yesterday at 18:02. Update Aleph to see later changes.")
    #expect(short(.stopped(limit: 400_000), "2026-12-18T18:02:00Z") == "As of Friday, 18 December at 18:02, before it grew too large.")
    #expect(short(.old, "2025-12-19T08:30:00Z") == "As of Friday, 19 December 2025 at 08:30.")
}

@Test func aCopyIsStaleAfterADayOrAFailedReadOrAStop() throws {
    let now = at("2026-12-23T10:00:00Z")
    let fresh = try decode(snapshotJSON(writtenAt: now.addingTimeInterval(-23 * 3600).timeIntervalSince1970 * 1000))
    let old = try decode(snapshotJSON(writtenAt: now.addingTimeInterval(-25 * 3600).timeIntervalSince1970 * 1000))
    #expect(Staleness.of(fresh, failure: nil, stopped: nil, at: now) == nil)
    #expect(Staleness.of(old, failure: nil, stopped: nil, at: now) == .old)
    #expect(Staleness.of(fresh, failure: .undecodable("x"), stopped: nil, at: now) == .failed(.undecodable("x")))
    let stop = SnapshotStopped(version: 1, writtenAt: 0, blocks: 400_001, limit: 400_000)
    #expect(Staleness.of(fresh, failure: nil, stopped: stop, at: now) == .stopped(limit: 400_000))
}

// MARK: Reading again

private func temporaryWorkspace() throws -> URL {
    let folder = FileManager.default.temporaryDirectory.appending(path: "read-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder.appending(path: ".aleph/history"), withIntermediateDirectories: true)
    return folder
}

private func write(_ text: String, in folder: URL, at path: String = snapshotPath) throws {
    let url = folder.appending(path: path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(text.utf8).write(to: url, options: .atomic)
}

/// Waits for the folder's watcher to settle: a notice it sends reads in a task of its own.
@MainActor private func settle(_ graph: Graph, reads: Int) async throws {
    for _ in 0..<50 where graph.reads < reads { try await Task.sleep(for: .milliseconds(20)) }
    try await Task.sleep(for: .milliseconds(300))
}

@Test @MainActor func aChangeToHistorysFilesReadsNothingAndANewSnapshotReadsOnce() async throws {
    let folder = try temporaryWorkspace()
    defer { try? FileManager.default.removeItem(at: folder) }
    try write(snapshotJSON(writtenAt: 1000), in: folder)
    let graph = Graph()
    await graph.open(folder)
    try await settle(graph, reads: 1)
    #expect(graph.reads == 1)
    #expect(graph.snapshot?.writtenAt == 1000)

    // History writes its files in `.aleph/`, and the app comes to the front: nothing is read.
    try write(#"{"kept":true}"#, in: folder, at: ".aleph/history/2026-12-23.json")
    await graph.refresh()
    graph.foreground()
    try await settle(graph, reads: 1)
    #expect(graph.reads == 1)

    // The Mac writes a new snapshot: one read.
    try write(snapshotJSON(writtenAt: 2_000_000), in: folder)
    await graph.refresh()
    try await settle(graph, reads: 2)
    #expect(graph.reads == 2)
    #expect(graph.snapshot?.writtenAt == 2_000_000)

    // A broken one: the page keeps the last, says why, and doesn't read the same file again.
    try write("{\"version\":1,", in: folder)
    await graph.refresh()
    try await settle(graph, reads: 3)
    #expect(graph.reads == 3)
    #expect(graph.snapshot?.writtenAt == 2_000_000)
    guard case .failed(.undecodable) = graph.state else { Issue.record("\(graph.state)"); return }
    guard case .failed(.undecodable)? = graph.staleness(at: .now) else { Issue.record("not stale"); return }
    await graph.refresh()
    #expect(graph.reads == 3)

    // Asked to, it reads whatever the file says.
    await graph.refresh(force: true)
    try await settle(graph, reads: 4)
    #expect(graph.reads == 4)
}

@Test func theWorkspaceShownGoesBeforeAReadOnlyWhenThePhoneCantHoldBoth() {
    let mb = 1_048_576
    // 211 MB of snapshot: the read's peak is about 1.4 GB.
    #expect(!Graph.releasesFirst(bytes: 211 * mb, available: 2_000 * mb))
    #expect(Graph.releasesFirst(bytes: 211 * mb, available: 900 * mb))
    // Where iOS sets no limit, or the file's size is unknown, the workspace stays.
    #expect(!Graph.releasesFirst(bytes: 211 * mb, available: 0))
    #expect(!Graph.releasesFirst(bytes: nil, available: 900 * mb))
}
