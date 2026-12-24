import Foundation
import Testing
@testable import Aleph

// What lets a heavy workspace fit in the phone's memory, with search ready soon after it opens (backlog #1812):
// a read holds each id once, a node keeps its rare keys in boxes, the parents are one table of numbers, and
// search's words are built in slices after the page shows, answering once all of them are.

// MARK: Each id held once

private let child = "0f0e0d0c-0b0a-4000-8000-000000000001"
private let page = "0f0e0d0c-0b0a-4000-8000-000000000002"
private let field = "0f0e0d0c-0b0a-4000-8000-000000000003"

private func snapshotJSON(writtenAt: Int = 0, title: String = "See Page") -> String {
    """
    {"version":1,"writtenAt":\(writtenAt),"orgSha256":"","resultsSha256":"",
     "roots":{"home":"\(page)","library":"\(page)","calendar":"\(page)","tags":"\(page)","pinned":[]},
     "days":{},"tags":{"task":{"id":"\(page)"}},"fields":{"\(field)":{"name":"about","type":"free","multi":false}},
     "nodes":{
      "\(page)":{"title":"Page","created":0,"updated":0,"tags":["task"],"rows":[{"id":"\(child)"}]},
      "\(child)":{"title":"\(title)","created":0,"updated":0,"tags":["task"],
        "runs":[{"t":"text","s":"See "},{"t":"link","s":"Page","id":"\(page)","em":["bold"]}],
        "fields":[{"field":"\(field)","values":["\(page)"]}]}}}
    """
}

/// Where a string's bytes live: two strings that share them are one string held twice.
private func storage(_ s: String) -> UnsafeRawPointer? {
    s.utf8.withContiguousStorageIfAvailable { UnsafeRawPointer($0.baseAddress) } ?? nil
}

private func listStorage(_ list: [String]?) -> UnsafeRawPointer? {
    list?.withUnsafeBufferPointer { UnsafeRawPointer($0.baseAddress) } ?? nil
}

@Test func aReadHoldsEachIdOnceAndEachTagListOnce() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "aleph-heavy-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    try FileManager.default.createDirectory(at: SnapshotReader.url(in: folder).deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(snapshotJSON().utf8).write(to: SnapshotReader.url(in: folder))
    let s = try await SnapshotReader.read(folder: folder).snapshot

    let key = try #require(s.nodes.keys.first { $0 == page })
    let row = try #require(s.nodes[page]?.rows?.first?.id)
    let runs = try #require(s.nodes[child]?.runs)
    guard case .link(let target) = runs[1].kind else { Issue.record("no link"); return }
    let value = try #require(s.nodes[child]?.fields?.first?.values.first)
    // The page's id as a key, a link's target and a value's node: one string.
    #expect(storage(key) != nil)
    #expect(storage(target) == storage(key))
    #expect(storage(value) == storage(key))
    // The child's id as its key and as its parent's row.
    #expect(storage(s.nodes.keys.first { $0 == child }!) == storage(row))
    // Two nodes' tags, one list.
    #expect(listStorage(s.nodes[page]?.tags) == listStorage(s.nodes[child]?.tags))
}

@Test func aDecodeWithNoInternerReadsTheSameValues() throws {
    let plain = try JSONDecoder().decode(GraphSnapshot.self, from: Data(snapshotJSON().utf8))
    let decoder = JSONDecoder()
    decoder.userInfo[.interner] = Interner()
    let interned = try decoder.decode(GraphSnapshot.self, from: Data(snapshotJSON().utf8))
    #expect(Set(plain.nodes.keys) == Set(interned.nodes.keys))
    for (id, node) in plain.nodes {
        let other = try #require(interned.nodes[id])
        #expect(node.title == other.title)
        #expect(node.rows?.map(\.id) == other.rows?.map(\.id))
        #expect(node.runs?.map(\.kind) == other.runs?.map(\.kind))
        #expect(node.runs?.map(\.em) == other.runs?.map(\.em))
        #expect(node.fields?.map(\.values) == other.fields?.map(\.values))
        #expect(node.tags == other.tags)
    }
    // Without one, the page's key and its child's link are two strings of the same characters.
    let key = plain.nodes.keys.first { $0 == page }!
    guard case .link(let target) = plain.nodes[child]!.runs![1].kind else { Issue.record("no link"); return }
    #expect(target == key)
    #expect(storage(key) != nil)
    #expect(storage(target) != storage(key))
}

@Test func anInternerPassesAShortStringAsItIs() {
    let intern = Interner()
    // Fifteen bytes or fewer sit inside the string's own value: nothing to share.
    #expect(intern("task") == "task")
    let long = String(repeating: "a", count: 36)
    let again = String(repeating: "a", count: 36)
    #expect(storage(intern(long)) == storage(intern(again)))
    #expect(storage(Interner.off(long)) == storage(long))
}

// MARK: A node's rare keys in boxes

@Test func aNodeHoldsItsCommonKeysInEightyBytesAndARunItsFormulaInABox() {
    #expect(MemoryLayout<SnapshotNode>.size <= 80)
    #expect(MemoryLayout<SnapshotRun>.stride <= 56)
}

private func everyKey() -> SnapshotNode {
    SnapshotNode(
        title: "All", runs: [SnapshotRun(s: "All", em: ["bold"], kind: .text, formula: SnapshotFormula(name: nil, value: "2", error: nil))],
        kind: "formula", note: "A note", task: "done", closedAt: 5, created: 1, updated: 2, tags: ["task"], aliases: ["Every"],
        fields: [FieldValues(field: "f", values: ["v"])], rows: [Row(id: "r", clone: true)], results: ["x"], orphan: true,
        madeAt: "place", places: ["a", "b"], coordinates: [38.7, -9.1], filter: SnapshotFilter(matched: 1, total: 2, shown: [:]),
        formula: SnapshotFormula(name: "Total", value: "3", error: nil), icon: "🌿", cover: "assets/c.png", layout: "document",
        date: "2026-12-23", implied: ["day"], hidden: ["g"], view: SnapshotView(hideDone: true), codeLanguage: "swift",
        cards: SnapshotCards(fit: true), templateSource: "t", templateDeleted: ["u"], hiddenRows: ["w"]
    )
}

@Test func aNodeReadsBackEveryKeyItWasGiven() {
    let n = everyKey()
    #expect(n.title == "All" && n.runs?.first?.formula?.value == "2" && n.kind == "formula" && n.note == "A note")
    #expect(n.task == "done" && n.closedAt == 5 && n.created == 1 && n.updated == 2 && n.tags == ["task"])
    #expect(n.aliases == ["Every"] && n.fields?.first?.values == ["v"] && n.rows?.first?.clone == true)
    #expect(n.results == ["x"] && n.orphan == true && n.madeAt == "place" && n.places == ["a", "b"])
    #expect(n.coordinates == [38.7, -9.1] && n.filter?.total == 2 && n.formula?.name == "Total" && n.icon == "🌿")
    #expect(n.cover == "assets/c.png" && n.layout == "document" && n.date == "2026-12-23" && n.implied == ["day"])
    #expect(n.hidden == ["g"] && n.view?.hideDone == true && n.codeLanguage == "swift" && n.cards?.fit == true)
    #expect(n.templateSource == "t" && n.templateDeleted == ["u"] && n.hiddenRows == ["w"])
}

@Test func aKeyWrittenOnACopyLeavesTheNodeItCameFromAsItWas() {
    let original = everyKey()
    var copy = original
    copy.icon = nil
    copy.madeAt = "elsewhere"
    copy.view = nil
    #expect(original.icon == "🌿" && original.madeAt == "place" && original.view?.hideDone == true)
    #expect(copy.icon == nil && copy.madeAt == "elsewhere" && copy.view == nil)
    // Every rare key taken off: the node reads as one that never had them.
    var bare = SnapshotNode(
        title: "Bare", runs: nil, kind: nil, note: nil, task: nil, closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: nil, results: nil, orphan: nil
    )
    bare.icon = "🌿"
    bare.icon = nil
    #expect(bare.icon == nil && bare.madeAt == nil && bare.note == nil)
}

@Test func aTaskWithAWordThePhoneDoesntKnowKeepsIt() throws {
    let built = SnapshotNode(
        title: "Waiting", runs: nil, kind: nil, note: nil, task: "waiting", closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: nil, results: nil, orphan: nil
    )
    #expect(built.task == "waiting")
    let read = try JSONDecoder().decode(SnapshotNode.self, from: Data(#"{"title":"W","created":0,"updated":0,"task":"waiting"}"#.utf8))
    #expect(read.task == "waiting")
    #expect(try JSONDecoder().decode(SnapshotNode.self, from: Data(#"{"title":"T","created":0,"updated":0,"task":"todo"}"#.utf8)).task == "todo")
}

// MARK: The parents as numbers

/// Each node's parents as the phone kept them before the table: a map of lists, in the order the nodes come.
private func parentsMap(_ s: GraphSnapshot) -> [String: [String]] {
    var parents: [String: [String]] = [:]
    for (id, node) in s.nodes where node.kind != "search" {
        for row in node.rows ?? [] where s.nodes[row.id] != nil { parents[row.id, default: []].append(id) }
    }
    return parents
}

@Test func theTableGivesEachNodeItsParentsAsTheMapDid() {
    let s = graph()
    let table = NodeTable(s)
    let map = parentsMap(s)
    #expect(table.count == s.nodes.count)
    for id in s.nodes.keys {
        #expect(table.parents(of: id) == map[id])
        #expect(table.hasParents(id) == (map[id] != nil))
    }
    #expect(table.parents(of: "no such node") == nil)
}

// MARK: Search's words, in slices

private let vocabulary = [
    "garden", "harbour", "lantern", "kiln", "ember", "fennel", "lusomar", "loja", "online", "nota", "colega",
    "pasabahçe", "reunião", "acções", "1", "2026", "Noémia", "kilns", "gardens", "hollow",
]

/// An invented workspace of about 400 nodes: pages of rows with notes, other names, tags, links, a row that is
/// one link, values, code and a calendar, in a seeded order so it reads the same each run.
private func graph() -> GraphSnapshot {
    var seed: UInt64 = 7
    func next(_ n: Int) -> Int {
        seed = seed &* 6364136223846793005 &+ 1442695040888963407
        return Int((seed >> 33) % UInt64(n))
    }
    func text(_ count: Int) -> String {
        (0..<count).map { _ in vocabulary[next(vocabulary.count)] }.joined(separator: next(4) == 0 ? ", " : " ")
    }
    func node(_ title: String, kind: String? = nil, note: String? = nil, tags: [String]? = nil, aliases: [String]? = nil,
              fields: [FieldValues]? = nil, rows: [String]? = nil, runs: [SnapshotRun]? = nil, updated: Double = 0) -> SnapshotNode {
        SnapshotNode(
            title: title, runs: runs, kind: kind, note: note, task: nil, closedAt: nil, created: Double(next(1000)), updated: updated,
            tags: tags, aliases: aliases, fields: fields, rows: rows?.map { Row(id: $0, clone: nil) }, results: nil, orphan: nil
        )
    }
    var nodes: [String: SnapshotNode] = [:]
    nodes["cal"] = node("Calendar", rows: ["y2026"])
    nodes["y2026"] = node("2026", rows: ["m11"])
    nodes["m11"] = node("2026-11 November", rows: ["d19"])
    nodes["d19"] = node("2026-11-19 Thursday", rows: ["day-row"])
    nodes["day-row"] = node("Kiln garden notes", updated: 3)
    nodes["t-colega"] = node("colega")
    nodes["tags"] = node("Tags", rows: ["t-colega"])
    var pages: [String] = []
    for p in 0..<12 {
        let id = "p\(p)"
        pages.append(id)
        var rows: [String] = []
        for r in 0..<30 {
            let rid = "\(id)-r\(r)"
            rows.append(rid)
            let kind = next(20) == 0 ? "code" : nil
            var fields: [FieldValues]? = nil
            if next(6) == 0 {
                let vid = "\(rid)-v"
                nodes[vid] = node(text(1 + next(2)), updated: Double(next(500)))
                fields = [FieldValues(field: "f-status", values: [vid])]
            }
            var runs: [SnapshotRun]? = nil
            var title = text(2 + next(8))
            if next(8) == 0 {
                let target = "p\(next(12))"
                title = "Page \(target)"
                runs = [SnapshotRun(s: title, em: nil, kind: .link(id: target), formula: nil)]
            } else if next(5) == 0 {
                let target = "p\(next(12))"
                runs = [SnapshotRun(s: title + " ", em: nil, kind: .text, formula: nil),
                        SnapshotRun(s: "Page \(target)", em: nil, kind: .link(id: target), formula: nil)]
                title += " Page \(target)"
            }
            nodes[rid] = node(
                title, kind: kind, note: next(5) == 0 ? text(4) : nil, tags: next(7) == 0 ? ["colega"] : nil,
                aliases: next(9) == 0 ? [text(2)] : nil, fields: fields, runs: runs, updated: Double(next(500))
            )
        }
        nodes[id] = node("Page \(id) " + text(2), rows: rows, updated: Double(next(500)))
    }
    // A page whose name the rows say without linking it.
    nodes["named"] = node("Fennel ember")
    nodes["h"] = node("Home", rows: pages)
    nodes["lib"] = node("Library", rows: pages + ["named"])
    return GraphSnapshot(
        version: 1, writtenAt: 0, orgSha256: "", resultsSha256: "",
        roots: Roots(home: "h", library: "lib", calendar: "cal", tags: "tags", pinned: []),
        days: ["2026-11-19": "d19"], tags: ["colega": Tag(id: "t-colega", color: nil, extends: nil)],
        fields: ["f-status": Field(name: "status", type: "free", multi: false)],
        nodes: nodes
    )
}

private let queries = [
    "garden", "ga", "kiln garden", "lusomar loja", "loja online", "reuniao", "accoes", "pasabahce", "noemia", "colega",
    "kilnn", "arde", "1", "2026", "page p3", "fennel ember lantern", "z", "gardens", "hollow kiln", "nota 1",
]

@Test func theWordsBuiltInSlicesAnswerAsTheWholeIndexDoes() {
    let s = graph()
    let whole = SearchIndex.build(s)
    for size in [1, 7, 64] {
        let sliced = SearchIndex.build(s, sliceSize: size)
        for q in queries {
            let a = whole.search(q), b = sliced.search(q)
            #expect(a.results == b.results, "\(q), slices of \(size)")
            #expect(a.total == b.total, "\(q), slices of \(size)")
        }
    }
    // The queries reach every tier the walk sorts, so a slice's order would show.
    #expect(!whole.search("garden").results.isEmpty)
}

@Test func searchAnswersOnlyOnceItsWordsAreBuiltAndThePathsAtOnce() async {
    let s = graph()
    let paths = SearchIndex.paths(s, table: NodeTable(s))
    #expect(!paths.isReady)
    #expect(paths.search("garden").results.isEmpty)
    // A row's path reads the paths alone.
    #expect(paths.crumbs(of: "p3-r4") == SearchIndex.build(s).crumbs(of: "p3-r4"))
    let counts = Counts()
    let words = await paths.buildWords(sliceSize: 50) { done in counts.add(done) }
    let ready = paths.with(words: words)
    #expect(ready.isReady)
    for q in queries { #expect(ready.search(q).results == SearchIndex.build(s).search(q).results, "\(q)") }
    // Each slice moved the count, and the last count is every node the words index.
    #expect(counts.all.count == paths.slices(size: 50).count)
    #expect(counts.all == counts.all.sorted())
    #expect(counts.all.last == paths.entryCount)
}

nonisolated private final class Counts: @unchecked Sendable {
    private let lock = NSLock()
    private var counts: [Int] = []
    func add(_ n: Int) { lock.withLock { counts.append(n) } }
    var all: [Int] { lock.withLock { counts } }
}

@Test func aPageWaitsForTheWordsForItsUnlinkedMentions() async {
    let s = graph()
    let derived = await Derived.of(s)
    let paths = derived.paths
    let build = Task { await paths.buildWords(sliceSize: 25) { _ in } }
    let pending = paths.with(words: nil, building: build)
    let whole = SearchIndex.build(s)
    for id in ["named", "p0", "p5", "t-colega", "p11"] {
        #expect(await pending.unlinkedLater(of: id, in: derived.relations) == whole.unlinked(of: id, in: derived.relations))
    }
    #expect(!whole.unlinked(of: "named", in: derived.relations).isEmpty)
}

@Test func aBuildStoppedByALaterReadGivesNoWords() async {
    let s = graph()
    let paths = SearchIndex.paths(s, table: NodeTable(s))
    let words = await Task { () -> SearchIndex.Words? in
        withUnsafeCurrentTask { $0?.cancel() }
        return await paths.buildWords(sliceSize: 10) { _ in }
    }.value
    #expect(words == nil)
}

@Test func theWordsAreCutAsTheRuleCutsThem() throws {
    let texts = [
        "", "   ", "Kiln, garden & lantern!", "ABC def123 4-5", "x", "Reunião de equipa", "Zé Carlos, 1:1 (24 Ago)",
        "naïve café", "東京タワー visit", "tab\tand\nnewline", "under_score", "a.b.c", "Ŀ ǅ",
    ]
    for text in texts {
        var words: [String] = []
        var lengths: [Int] = []
        SearchIndex.eachWord(text) { word, length in
            words.append(word)
            lengths.append(length)
        }
        #expect(words == SearchWords.searchWords(text), "\(text)")
        #expect(lengths == words.map(\.utf16.count), "\(text)")
    }
}

@Test func searchSaysItIsGettingReadyAndKeepsWhatWasTyped() {
    #expect(SearchCover.gettingReady(nil, typed: "") == "Search is getting ready…")
    let count = "Search is getting ready: \(16_384.formatted()) of \(358_201.formatted()) nodes."
    #expect(SearchCover.gettingReady((16_384, 358_201), typed: "") == count)
    #expect(SearchCover.gettingReady((16_384, 358_201), typed: "kiln") == count + " The nodes holding “kiln” appear once it’s done.")
}

@Test @MainActor func aReadAfterTheFirstChangesThePageAndItsSearchTogether() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "aleph-heavy-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = SnapshotReader.url(in: folder)
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(snapshotJSON(writtenAt: 1000, title: "See Page by the kiln").utf8).write(to: file, options: .atomic)
    let graph = Graph()
    await graph.open(folder)
    // The first read shows the page at once, and search answers once its words are built.
    for _ in 0..<200 where !graph.search.answers { try await Task.sleep(for: .milliseconds(10)) }
    #expect(graph.search.search("kiln").results.map(\.id) == [child])

    // The Mac writes again: at the moment the page shows the new snapshot, search answers for it.
    try Data(snapshotJSON(writtenAt: 2000, title: "See Page by the lantern").utf8).write(to: file, options: .atomic)
    await graph.refresh()
    let deadline = ContinuousClock.now + .seconds(5)
    while graph.snapshot?.writtenAt != 2000, ContinuousClock.now < deadline { await Task.yield() }
    #expect(graph.snapshot?.writtenAt == 2000)
    #expect(graph.search.answers)
    #expect(graph.searchProgress == nil)
    #expect(graph.search.search("lantern").results.map(\.id) == [child])
    #expect(graph.search.search("kiln").results.isEmpty)
}
