import Foundation
import Testing
@testable import Aleph

// A page's relations: "Tagged with this" and "Held by", worked out from the snapshot (backlog #1775).

/// Tags `person` (extends `being`) and `being`; `person` gives field `age` through its Fields row.
/// `a` carries person (edited at 5), `b` carries being (7), `c` carries none; `a` and `c` hold `age`, and `c` holds `city` too.
private func snapshot() throws -> GraphSnapshot {
    func n(_ title: String, updated: Int = 0, extra: String = "") -> String { "{\"title\":\"\(title)\",\"created\":0,\"updated\":\(updated)\(extra)}" }
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"","roots":{"home":"a","library":"a","calendar":"a","tags":"a","pinned":[]},
     "days":{},"tags":{"person":{"id":"tp","extends":["being"]},"being":{"id":"tb"}},
     "fields":{"age":{"name":"age","type":"number","multi":false},"city":{"name":"city","type":"free","multi":false}},
     "nodes":{
      "tp":\(n("person", extra: ",\"rows\":[{\"id\":\"fs\"}]")),
      "fs":\(n("Fields", extra: ",\"kind\":\"fields\",\"rows\":[{\"id\":\"age\"}]")),
      "tb":\(n("being")),
      "age":\(n("age")), "city":\(n("city")),
      "a":\(n("Zed", updated: 5, extra: ",\"tags\":[\"person\"],\"fields\":[{\"field\":\"age\",\"values\":[\"3\"]}]")),
      "b":\(n("Bea", updated: 7, extra: ",\"tags\":[\"being\"]")),
      "c":\(n("Cy", updated: 9, extra: ",\"fields\":[{\"field\":\"age\",\"values\":[\"4\"]},{\"field\":\"city\",\"values\":[\"Faro\"]},{\"field\":\"age\",\"values\":[]}]")),
      "d":\(n("Al", updated: 1, extra: ",\"fields\":[{\"field\":\"age\",\"values\":[\"9\"]}]"))}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

@Test func aTagsCarriersIncludeThoseOfTheTagsExtendingItNewestEditFirst() throws {
    let tagged = Derived.tagged(in: try snapshot())
    #expect(tagged["being"] == ["b", "a"])
    #expect(tagged["person"] == ["a"])
}

@Test func aTagThatExtendsItselfIsWalkedOnce() throws {
    let s = try JSONDecoder().decode(GraphSnapshot.self, from: Data("""
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"","roots":{"home":"a","library":"a","calendar":"a","tags":"a","pinned":[]},
     "days":{},"tags":{"x":{"id":"tx","extends":["y"]},"y":{"id":"ty","extends":["x"]}},"fields":{},
     "nodes":{"a":{"title":"A","created":0,"updated":0,"tags":["x"]}}}
    """.utf8))
    #expect(Derived.lineage(of: "x", in: s) == ["x", "y"])
    #expect(Derived.tagged(in: s)["y"] == ["a"])
}

@Test func aFieldIsHeldByTheNodesWithAValueAndNoTagGivingIt() throws {
    let held = Derived.held(in: try snapshot())
    // `a` is tagged person, which gives age, so it is left out; Al and Cy hold it ad hoc, by name.
    #expect(held["age"] == ["d", "c"])
    #expect(held["city"] == ["c"])
}

@Test func aTagGivesTheFieldsOfTheTagsItExtends() throws {
    let s = try snapshot()
    #expect(Derived.givenFields(by: "person", in: s) == ["age"])
    #expect(Derived.givenFields(by: "being", in: s).isEmpty)
}

// A page's groups as the Mac lists them (backlog #1801): one case a rule, over an invented graph.

private let root = "00000000-0000-0000-0000-000000000001"
private let favorites = "00000000-0000-0000-0000-000000000006"
private let properties = "00000000-0000-0000-0000-000000000005"

/// A page, `river`, that rows link to, values name and other places hold, with tags, fields and a place around it.
///
/// - `river` sits under Home, Lake and Pond (its `places`, oldest first: Lake, Home, Pond), in the Library and in Favorites.
/// - `a` (edited at 10) links to it from Home and Lake; `b` (20) twice, from the Library and Favorites alone;
///   `c` (30) from the Library and Home; `code1`, a code block, and `river` itself link to it too.
/// - `h1` (3) and `h3` (9) hold it as a topic under "Notes on it", `h3` as its pages under the same heading, and
///   `h2` (7) as an author under "Writers"; `h4` (4) holds it twice as an author with no heading; `h5` (5) holds `val`,
///   a value with no row that links to it; `h6` holds it in a field Aleph fills in; `w`, a value itself, holds it.
/// - #book (binding author), #poem (binding author, extending book) and #novel (binding pages, extending book),
///   listed under Tags as book, poem, novel; `h1` carries novel, `h2` poem, `h3` book.
/// - `park`, a place with coordinates, where `mb` and `ma` were made (created at 9) and `mc` (at 5); `mz` was made
///   at Lake, which has none; `dup` sits under Root, Home, Lake twice,
///   the Library and Favorites; a day, 2026-10-20, that `h7` dates by its text and `h8` names.
private func graph() throws -> GraphSnapshot {
    func n(_ title: String, created: Int = 0, updated: Int = 0, _ extra: String = "") -> String {
        "{\"title\":\"\(title)\",\"created\":\(created),\"updated\":\(updated)\(extra)}"
    }
    func rows(_ ids: String...) -> String { ",\"rows\":[" + ids.map { "{\"id\":\"\($0)\"}" }.joined(separator: ",") + "]" }
    func link(_ to: String) -> String { ",\"runs\":[{\"t\":\"text\",\"s\":\"See \"},{\"t\":\"link\",\"s\":\"it\",\"id\":\"\(to)\"}]" }
    func held(_ fields: (String, [String], String?)...) -> String {
        ",\"fields\":[" + fields.map { f in
            "{\"field\":\"\(f.0)\",\"values\":[\(f.1.map { "\"\($0)\"" }.joined(separator: ","))]\(f.2.map { ",\"section\":\"\($0)\"" } ?? "")}"
        }.joined(separator: ",") + "]"
    }
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"home","library":"lib","calendar":"cal","tags":"tagsroot","pinned":[]},
     "days":{"2026-10-20":"d20"},
     "tags":{"book":{"id":"tg-book"},"poem":{"id":"tg-poem","extends":["book"]},"novel":{"id":"tg-novel","extends":["book"]}},
     "fields":{"f-author":{"name":"author","type":"free","multi":true},"f-pages":{"name":"pages","type":"number","multi":false},
               "f-topic":{"name":"topic","type":"free","multi":false},"f-made":{"name":"made","type":"date","multi":false,"setBy":"created"},
               "f-due":{"name":"due","type":"date","multi":false}},
     "nodes":{
      "\(root)":\(n("Root", rows("home", "lib", "tagsroot", properties, favorites, "cal", "dup"))),
      "home":\(n("Home", rows("river", "a", "c", "lake", "notes", "h1", "h2", "h3", "h4", "h5", "h6", "h7", "h8", "dup", "park", "ma", "mb", "mc", "code1", "pond"))),
      "lake":\(n("Lake", created: 1, rows("a", "river", "dup", "dup"))),
      "pond":\(n("Pond", created: 2, rows("river"))),
      "lib":\(n("Library", rows("b", "c", "river", "dup"))),
      "\(favorites)":\(n("Favorites", rows("b", "river", "dup"))),
      "\(properties)":\(n("Properties", rows("f-author", "f-pages", "f-topic"))),
      "tagsroot":\(n("Tags", rows("tg-book", "tg-poem", "tg-novel"))),
      "tg-book":\(n("book", rows("fs-book"))), "fs-book":\(n("Fields", ",\"kind\":\"fields\"" + rows("f-author"))),
      "tg-poem":\(n("poem", rows("fs-poem"))), "fs-poem":\(n("Fields", ",\"kind\":\"fields\"" + rows("f-author"))),
      "tg-novel":\(n("novel", rows("fs-novel"))), "fs-novel":\(n("Fields", ",\"kind\":\"fields\"" + rows("f-pages"))),
      "notes":\(n("Notes", rows("f-author"))),
      "f-author":\(n("author")), "f-pages":\(n("pages")), "f-topic":\(n("topic")),
      "river":\(n("River", link("river") + ",\"places\":[\"lake\",\"home\",\"pond\"]")),
      "a":\(n("Walk", updated: 10, link("river"))),
      "b":\(n("Swim", updated: 20, ",\"runs\":[{\"t\":\"link\",\"s\":\"it\",\"id\":\"river\"},{\"t\":\"link\",\"s\":\"again\",\"id\":\"river\"}]")),
      "c":\(n("Row", updated: 30, link("river"))),
      "code1":\(n("print(it)", updated: 40, ",\"kind\":\"code\"" + link("river"))),
      "val":\(n("Notes on it", link("river"))),
      "h1":\(n("Call notes", updated: 3, ",\"tags\":[\"novel\"]" + held(("f-topic", ["river"], "Notes on it")))),
      "h2":\(n("Verse", updated: 7, ",\"tags\":[\"poem\"]" + held(("f-author", ["river"], "Writers")))),
      "h3":\(n("Budget", updated: 9, ",\"tags\":[\"book\"]" + held(("f-topic", ["river"], "Notes on it"), ("f-pages", ["river"], "Notes on it")))),
      "h4":\(n("Fourth", updated: 4, held(("f-author", ["river", "river"], nil)))),
      "h5":\(n("Draft", updated: 5, held(("f-topic", ["val"], nil), ("f-pages", ["w"], nil)))),
      "h6":\(n("Stamped", updated: 6, held(("f-made", ["river"], nil)))),
      "w":\(n("Lives in a field", updated: 50, held(("f-author", ["river"], nil)))),
      "cal":\(n("Calendar", rows("d20"))), "d20":\(n("2026-10-20 Tuesday")),
      "h7":\(n("Typed a day", updated: 11, held(("f-due", ["2026-10-20"], nil)))),
      "h8":\(n("Names the day", updated: 12, held(("f-due", ["d20"], nil)))),
      "park":\(n("Park", ",\"coordinates\":[38.7,-9.1]")),
      "mz":\(n("By the water", created: 7, ",\"madeAt\":\"lake\"")),
      "ma":\(n("Bench", created: 9, ",\"madeAt\":\"park\"")), "mb":\(n("Pond view", created: 9, ",\"madeAt\":\"park\"")),
      "mc":\(n("Gate", created: 5, ",\"madeAt\":\"park\"")),
      "dup":\(n("Copied", rows()))}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

/// A page's groups, each its title and its rows' nodes, read through `cameThrough`.
private func groups(of id: String, cameThrough: String? = nil) async throws -> [(title: String, nodes: [String])] {
    let derived = await Derived.of(try graph())
    return derived.relations.groups(of: id, cameThrough: cameThrough).map { ($0.title, $0.entries.map(\.node)) }
}

private func group(_ title: String, of id: String, cameThrough: String? = nil) async throws -> [String]? {
    try await groups(of: id, cameThrough: cameThrough).first { $0.title == title }?.nodes
}

@Test func aPagesGroupsComeInTheMacsOrderEachLeftOutWhenEmpty() async throws {
    #expect(try await groups(of: "river", cameThrough: "home").map(\.title) == [
        "Writers", "Notes on it", "Mentioned in", "Cloned in", "Appears as Author", "Appears as Topic",
    ])
    #expect(try await groups(of: "tg-book", cameThrough: "tagsroot").map(\.title) == ["Tagged with this", "Extended by"])
    #expect(try await groups(of: "f-author", cameThrough: properties).map(\.title) == ["Cloned in", "Used by tags", "Held by"])
    #expect(try await groups(of: "park", cameThrough: "home").map(\.title) == ["Made here"])
}

@Test func madeHereListsTheNotesMadeAtAPlaceWithCoordinatesNewestFirstThenById() async throws {
    #expect(try await group("Made here", of: "park") == ["ma", "mb", "mc"])
    // Lake has no coordinates, so it is no place on the Mac's map, and its page lists no Made here.
    #expect(try await group("Made here", of: "lake") == nil)
}

@Test func aSectionAnInverseNameGivesListsItsHoldersInReferencesOrderEachOnce() async throws {
    // Sections in their first holder's order (author, then pages, then topic); h3 holds it twice under one heading.
    let all = try await groups(of: "river", cameThrough: "home")
    #expect(all[0].title == "Writers" && all[0].nodes == ["h2"])
    #expect(all[1].title == "Notes on it" && all[1].nodes == ["h3", "h1"])
}

@Test func taggedWithThisListsATagsCarriersAndThoseOfTagsExtendingIt() async throws {
    #expect(try await group("Tagged with this", of: "tg-book") == ["h3", "h2", "h1"])
    #expect(try await group("Tagged with this", of: "tg-poem") == ["h2"])
}

@Test func mentionedInListsEachPlaceOfARowThatLinksNewestEditFirst() async throws {
    let derived = await Derived.of(try graph())
    let mentioned = try #require(derived.relations.groups(of: "river", cameThrough: nil).first { $0.title == "Mentioned in" })
    // c lives at Home, so its Library entry goes; b lives in the Library alone, and its pin goes; a once a place.
    // The page itself and the code block are left out, and a value with no row too.
    #expect(mentioned.entries == [
        .init(node: "c", place: "home"), .init(node: "b", place: "lib"), .init(node: "a", place: "home"), .init(node: "a", place: "lake"),
    ])
}

@Test func clonedInListsTheParentsOfTheOtherPlacesOnceEach() async throws {
    // The snapshot's places, oldest first, the one the page came through left out, with the Library and Favorites.
    #expect(try await group("Cloned in", of: "river", cameThrough: "home") == ["lake", "pond"])
    #expect(try await group("Cloned in", of: "river", cameThrough: "lake") == ["home", "pond"])
    // From the rows: Root, the Library and Favorites left out, Lake once though it holds the node twice.
    #expect(try await group("Cloned in", of: "dup") == ["home", "lake"])
    // A definition's homes, the Properties anchor and a tag's Fields, are "Used by tags"' to list.
    #expect(try await group("Cloned in", of: "f-author") == ["notes"])
}

@Test func appearsAsListsTheHoldersNoSectionTakesByFieldNameEachOnce() async throws {
    // h4 names it twice; h5's value mentions it beside other words; a field Aleph fills in, and a holder that lives
    // in a field, count for nothing.
    #expect(try await group("Appears as Author", of: "river") == ["h4"])
    #expect(try await group("Appears as Topic", of: "river") == ["h5"])
    let all = try await groups(of: "river").flatMap(\.nodes)
    #expect(!all.contains("h6") && !all.contains("w"))
}

@Test func aDaysAppearsAsAddsTheDateValuesCoveringItToTheValuesNamingIt() async throws {
    #expect(try await groups(of: "d20", cameThrough: "cal").map(\.title) == ["Appears as Due"])
    #expect(try await group("Appears as Due", of: "d20", cameThrough: "cal") == ["h8", "h7"])
}

@Test func usedByTagsListsTheTagsBindingAFieldThemselvesByName() async throws {
    #expect(try await group("Used by tags", of: "f-author") == ["tg-book", "tg-poem"])
    // Novel extends book, which binds author, but binds only pages itself.
    #expect(try await group("Used by tags", of: "f-pages") == ["tg-novel"])
}

@Test func heldByListsAFieldsAdHocHoldersByName() async throws {
    #expect(try await group("Held by", of: "f-topic") == ["h3", "h1", "h5"])
}

@Test func extendedByListsTheTagsExtendingATagInTheTagsListsOrder() async throws {
    #expect(try await group("Extended by", of: "tg-book") == ["tg-poem", "tg-novel"])
    #expect(try await group("Extended by", of: "tg-poem") == nil)
}

// "Unlinked mentions" as the Mac lists them (backlog #1801, step 4, `unlinked-mentions.ts`): the rows whose text says
// one of a page's names, whole words in order, outside every link, with no link to the page; one entry a place.

/// A page, `pg` ("Lantern", also "Old lamp"), and the rows around it, each edited at the time its comment gives:
/// - `r1` (10) says it under Home and Lake; `r2` (20) says "Lanterns", another word; `r3` (30) links to the page;
///   `r4` (40) says it only as another link's label; `r5` (50) says it beside a link elsewhere; `r6` (60) is code;
///   `r7` (70) says "lantern," with its comma; `r8` (80) says "old lamp" under the Library and Home; `r9` (90) says
///   "Old lamp" in the Library alone; `r10` (100) says it as a web address's label; `r12` (130) as a link's label
///   with an accent, and `r13` (140) with its link holding "tern"; `val`, a value with no row, says it.
/// - The tag #lantern, and the field "Glowing", which `r11` names; "Ana" (also "Aninha"), "Zoé", "Zoe" and
///   "Mid-year review", with rows saying each.
private func unlinkedGraph() throws -> GraphSnapshot {
    func n(_ title: String, created: Int = 0, updated: Int = 0, _ extra: String = "") -> String {
        "{\"title\":\"\(title)\",\"created\":\(created),\"updated\":\(updated)\(extra)}"
    }
    func rows(_ ids: String...) -> String { ",\"rows\":[" + ids.map { "{\"id\":\"\($0)\"}" }.joined(separator: ",") + "]" }
    func runs(_ list: String...) -> String { ",\"runs\":[" + list.joined(separator: ",") + "]" }
    func text(_ s: String) -> String { "{\"t\":\"text\",\"s\":\"\(s)\"}" }
    func link(_ s: String, _ id: String) -> String { "{\"t\":\"link\",\"s\":\"\(s)\",\"id\":\"\(id)\"}" }
    func web(_ s: String) -> String { "{\"t\":\"web\",\"s\":\"\(s)\",\"href\":\"https://example.org\"}" }
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"home","library":"lib","calendar":"cal","tags":"tagsroot","pinned":[]},
     "days":{},
     "tags":{"lantern":{"id":"tg-lantern"}},
     "fields":{"f-glow":{"name":"Glowing","type":"free","multi":false}},
     "nodes":{
      "\(root)":\(n("Root", rows("home", "lib", "tagsroot", properties, favorites, "cal"))),
      "home":\(n("Home", rows("pg", "lake", "r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r10", "r11", "r12", "r13", "h1", "ana", "ra1", "ra2", "zoe", "rz", "mid", "rm1", "rm2"))),
      "lake":\(n("Lake", created: 1, rows("r1"))),
      "lib":\(n("Library", rows("r8", "r9"))),
      "\(favorites)":\(n("Favorites", rows("r1"))),
      "\(properties)":\(n("Properties", rows("f-glow"))),
      "cal":\(n("Calendar")),
      "tagsroot":\(n("Tags", rows("tg-lantern"))),
      "tg-lantern":\(n("lantern")), "f-glow":\(n("Glowing")),
      "pg":\(n("Lantern", ",\"aliases\":[\"Old lamp\"]")),
      "r1":\(n("Lantern fair", updated: 10)),
      "r2":\(n("Lanterns at dusk", updated: 20)),
      "r3":\(n("Saw the Lantern", updated: 30, runs(text("Saw the "), link("Lantern", "pg")))),
      "r4":\(n("Bought a Lantern", updated: 40, runs(text("Bought a "), link("Lantern", "lake")))),
      "r5":\(n("Lantern near it", updated: 50, runs(text("Lantern near "), link("it", "lake")))),
      "r6":\(n("lantern", updated: 60, ",\"kind\":\"code\"")),
      "r7":\(n("The lantern, lit.", updated: 70)),
      "r8":\(n("an old lamp here", updated: 80)),
      "r9":\(n("Old lamp", updated: 90)),
      "r10":\(n("Read Lantern", updated: 100, runs(text("Read "), web("Lantern")))),
      "r11":\(n("Glowing embers lantern", updated: 110)),
      "r12":\(n("Bought a Lántern", updated: 130, runs(text("Bought a "), link("Lántern", "lake")))),
      "r13":\(n("Lantern", updated: 140, runs(text("Lan"), link("tern", "lake")))),
      "h1":\(n("Holder", ",\"fields\":[{\"field\":\"f-glow\",\"values\":[\"val\"]}]")),
      "val":\(n("Lantern lit", updated: 120)),
      "ana":\(n("Ana", ",\"aliases\":[\"Aninha\"]")),
      "ra1":\(n("Ana came", updated: 1)), "ra2":\(n("Aninha came", updated: 2)),
      "zoe":\(n("Zoé")), "zoe3":\(n("Zoe")), "rz":\(n("Zoe sang", updated: 3)),
      "mid":\(n("Mid-year review")),
      "rm1":\(n("Mid year review!", updated: 4)), "rm2":\(n("mid-year plans", updated: 5))}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

/// A page's Unlinked mentions, each its row's node and the place it is listed at.
private func unlinked(of id: String) async throws -> [String] {
    let s = try unlinkedGraph()
    let derived = await Derived.of(s)
    return SearchIndex.build(s).unlinked(of: id, in: derived.relations).map { "\($0.node)@\($0.place ?? "")" }
}

@Test func unlinkedMentionsListTheRowsSayingAPagesNamesOutsideLinksOneEntryAPlaceNewestFirst() async throws {
    // r9 in the Library alone; r8 under Home only, its Library entry left out; r1 at Home and at Lake, Favorites left
    // out; the tag's own row under Tags says "lantern" too.
    let listed = try await unlinked(of: "pg")
    #expect(listed == ["r11@home", "r9@lib", "r8@home", "r7@home", "r5@home", "r1@home", "r1@lake", "tg-lantern@tagsroot"], "\(listed)")
}

@Test func unlinkedMentionsLeaveOutALinkedRowANameInsideALinkAnotherWordCodeAndAValue() async throws {
    let listed = Set(try await unlinked(of: "pg").map { String($0.prefix { $0 != "@" }) })
    // r2 says "Lanterns"; r3 links to the page; r4, r10 and r12 say it as a link's or an address's label, r12's with
    // an accent; r13's link holds half of the word; r6 is code; val lives in a field alone; the page says its own name.
    for id in ["r2", "r3", "r4", "r6", "r10", "r12", "r13", "val", "pg"] { #expect(!listed.contains(id), "\(id)") }
}

@Test func unlinkedMentionsSkipNamesUnderFourBytes() async throws {
    // "Ana" is three bytes: only its other name, "Aninha", is looked for.
    #expect(try await unlinked(of: "ana") == ["ra2@home"])
    // "Zoé" is four bytes in UTF-8 and "Zoe" three: the first is looked for, as a word with its accent off.
    #expect(try await unlinked(of: "zoe") == ["rz@home"])
    #expect(try await unlinked(of: "zoe3").isEmpty)
}

@Test func unlinkedMentionsReadPunctuationAsTheMacsWordsDo() async throws {
    // "Mid-year review" is the words mid, year, review, in that order: "Mid year review!" says it, "mid-year plans" doesn't.
    #expect(try await unlinked(of: "mid") == ["rm1@home"])
}

@Test func aTagsPageAndAFieldsPageListNoUnlinkedMentions() async throws {
    #expect(try await unlinked(of: "tg-lantern").isEmpty)
    #expect(try await unlinked(of: "f-glow").isEmpty)
}

// A done task its list hides (backlog #1819): the list's `hiddenRows` name it, and the snapshot carries no
// `places` for a task with one place. Errands hides both its tasks; Water the beds sits in Week too.
private func hiddenGraph() throws -> GraphSnapshot {
    func n(_ title: String, created: Int = 0, _ extra: String = "") -> String {
        "{\"title\":\"\(title)\",\"created\":\(created),\"updated\":\(created)\(extra)}"
    }
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"","roots":{"home":"home","library":"lib","calendar":"cal","tags":"tags","pinned":[]},
     "days":{},"tags":{},"fields":{},
     "nodes":{
      "home":\(n("Home", ",\"rows\":[{\"id\":\"errands\"},{\"id\":\"week\"}]")),
      "lib":\(n("Library")), "cal":\(n("Calendar")), "tags":\(n("Tags")),
      "errands":\(n("Errands", created: 1, ",\"hiddenRows\":[\"letter\",\"water\"]")),
      "week":\(n("Week", created: 2, ",\"rows\":[{\"id\":\"water\",\"clone\":true}]")),
      "letter":\(n("Post the letter", created: 3, ",\"task\":\"done\"")),
      "water":\(n("Water the beds", created: 4, ",\"task\":\"done\",\"places\":[\"errands\",\"week\"]"))}}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

@Test func aDoneTaskItsListHidesHasThatListAsItsPlaceAndPathThoughTheListNeverDrawsIt() async throws {
    let s = try hiddenGraph()
    let derived = await Derived.of(s)
    #expect(derived.relations.places(of: "letter") == ["errands"])
    #expect(derived.relations.places(of: "water") == ["errands", "week"])
    // Reached with no place, its page's Cloned in names its one list, as when `places` named it.
    #expect(derived.relations.clonedIn(of: "letter", cameThrough: nil).map(\.node) == ["errands"])
    let index = SearchIndex.build(s)
    #expect(index.crumbs(of: "letter") == ["Home", "Errands"])
    // Reached through its path, the list it came through is left out, as on the Mac.
    let through = index.crumbItems(of: "letter", trail: true)?.last { $0.id != nil }?.id
    #expect(through == "errands")
    #expect(derived.relations.clonedIn(of: "letter", cameThrough: through).isEmpty)
    // The list draws its rows alone: the hidden tasks stay out of it.
    #expect(Outline.rows(of: "errands", in: s, open: []).isEmpty)
    #expect(Outline.rows(of: "week", in: s, open: []).map(\.node) == ["water"])
}
