import Foundation
import Testing
@testable import Aleph

// A list's rows as the Mac shows them in its view: a saved search's results (backlog
// #1778), each result's path above it when the search shows paths, and a plain list's
// rows (#1803); the values of the fields the view shows, the group headings, and the
// view chip in the Mac's words (`ViewChip.tsx`, `RowDetails.tsx`, `GroupHead.tsx`). The
// snapshot's side is held by the desktop's `snapshot-view.test.ts`, which checks these
// rules against the paths, values and headings the Mac draws.

private let favorites = SearchIndex.favoritesId

/// An invented garden: #job rows in a bed under Home, a hedge the Library holds alone,
/// a shed in the Library and pinned, a pot pinned and kept in the shed's corner, and a
/// search for the jobs set to `view`, with Stage, Due and Owner among the fields. Doing
/// is one of Stage's options and Ana a node of the Library: each a node of its own.
private func garden(view: String? = nil, layout: String? = nil, list: String = "jobs") throws -> GraphSnapshot {
    let viewKey = view.map { #","view":\#($0)"# } ?? ""
    let layoutKey = layout.map { #","layout":"\#($0)""# } ?? ""
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"home","library":"lib","calendar":"cal","tags":"tags","pinned":["shed","pot"]},"days":{},"tags":{},
     "fields":{"stage":{"name":"Stage","type":"free","multi":false},
               "due":{"name":"Due","type":"date","multi":false,"dateShow":"day"},
               "owner":{"name":"Owner","type":"free","multi":true},
               "blank":{"name":" ","type":"free","multi":false},
               "watered":{"name":"Watered","type":"boolean","multi":false}},
     "nodes":{
       "\(SearchIndex.rootId)":{"title":"Root","created":0,"updated":0,"rows":[{"id":"home"},{"id":"lib"},{"id":"cal"},{"id":"tags"},{"id":"\(favorites)"}]},
       "home":{"title":"Home","created":1,"updated":1,"rows":[{"id":"garden"},{"id":"jobs"}]},
       "lib":{"title":"Library","created":1,"updated":1,"rows":[{"id":"hedge"},{"id":"shed"},{"id":"ana"}]},
       "stages":{"title":"Options","kind":"options","created":1,"updated":1,"rows":[{"id":"doing"}]},
       "cal":{"title":"Calendar","created":1,"updated":1},
       "tags":{"title":"Tags","created":1,"updated":1},
       "\(favorites)":{"title":"Favorites","created":1,"updated":1,"rows":[{"id":"shed"},{"id":"pot"}]},
       "garden":{"title":"Garden","created":2,"updated":2,"rows":[{"id":"beds"}]},
       "beds":{"title":"Beds","created":3,"updated":3,"rows":[{"id":"beans"},{"id":"roses"}]\(list == "beds" ? viewKey : "")},
       "beans":{"title":"Plant the beans","created":4,"updated":4,"task":"todo",
                "fields":[{"field":"stage","values":["doing"]},{"field":"due","values":["2026-10-08"]},{"field":"owner","values":["ana","Rui"]}]},
       "roses":{"title":"Water the roses","created":5,"updated":5,"fields":[{"field":"due","values":["d1"]},{"field":"blank","values":["  "]}]},
       "hedge":{"title":"Trim the hedge","created":6,"updated":6},
       "shed":{"title":"Fix the shed","created":7,"updated":7,"rows":[{"id":"corner"}]},
       "corner":{"title":"The corner","created":8,"updated":8,"rows":[{"id":"pot"}]},
       "pot":{"title":"Repot the fern","created":9,"updated":9},
       "doing":{"title":"Doing","created":10,"updated":10},
       "ana":{"title":"Ana","created":10,"updated":10},
       "d1":{"title":"Thursday, 1 October 2026","date":"2026-10-01","created":10,"updated":10},
       "jobs":{"title":"Jobs","kind":"search","created":11,"updated":11,"results":["beans","roses","hedge","shed","pot"]\(list == "jobs" ? viewKey : "")\(layoutKey)}
     }}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

private func chip(_ view: String?, layout: String? = nil) throws -> ListInView.Chip? {
    ListInView.chip(of: "jobs", in: try garden(view: view, layout: layout))
}

@Test func aSearchsViewDecodesAndASnapshotFromBeforeItHasNone() throws {
    let s = try garden(view: #"{"sort":{"by":"field","field":"due","desc":true},"group":"stage","hideDone":true,"show":["stage","due"],"paths":true}"#)
    #expect(s.nodes["jobs"]?.view == SnapshotView(
        sort: .init(by: "field", field: "due", desc: true), group: "stage", hideDone: true, show: ["stage", "due"], paths: true
    ))
    #expect(try garden().nodes["jobs"]?.view == nil)
}

@Test func aResultShowsTheViewsFieldsOrElseTheSortsField() {
    #expect(ListInView.shownFields(nil) == [])
    #expect(ListInView.shownFields(SnapshotView(sort: .init(by: "text"))) == [])
    #expect(ListInView.shownFields(SnapshotView(sort: .init(by: "field", field: "due"))) == ["due"])
    #expect(ListInView.shownFields(SnapshotView(sort: .init(by: "field", field: "due"), show: ["stage", "owner"])) == ["stage", "owner"])
    // Sorted by a field and set to show none.
    #expect(ListInView.shownFields(SnapshotView(sort: .init(by: "field", field: "due"), show: [])) == [])
    // A sort by a field in the trash names none.
    #expect(ListInView.shownFields(SnapshotView(sort: .init(by: "field"))) == [])
}

@Test func theChipNamesTheViewInTheMacsWords() throws {
    #expect(try chip(#"{"sort":{"by":"created","desc":true},"paths":true}"#) == .init(
        words: "Created ↓ · Paths",
        said: "Sorted by date created, newest first. Each result shows its path above it."
    ))
    #expect(try chip(#"{"sort":{"by":"text"},"group":"stage","hideDone":true,"show":["stage","due","owner"]}"#) == .init(
        words: "Text ↑ · By Stage · Done hidden · Shows Stage, Due, Owner",
        said: "Sorted by text, A to Z. Grouped by Stage. Done tasks are hidden. Each node shows Stage, Due and Owner at the end of its line."
    ))
    #expect(try chip(#"{"sort":{"by":"field","field":"due"}}"#)?.words == "Due ↑")
    #expect(try chip(#"{"sort":{"by":"field","field":"due","desc":true}}"#)?.said == "Sorted by Due, high to low.")
    #expect(try chip(#"{"sort":{"by":"edited"}}"#)?.said == "Sorted by date edited, oldest first.")
    // A field with no name, or in the trash, as the Mac names one.
    #expect(try chip(#"{"sort":{"by":"field"},"show":["blank"]}"#)?.words == "a property ↑ · Shows a property")
    // The layout first, each the Mac names; a sort key this phone doesn't know left out.
    #expect(try chip(#"{"sort":{"by":"size"}}"#, layout: "document")?.words == "Document")
    #expect(try chip(nil, layout: "cards") == .init(words: "Cards", said: "Each child shows as a card in a grid."))
    #expect(try chip(#"{"hideDone":true}"#, layout: "tabs") == .init(
        words: "Tabs · Done hidden",
        said: "Each child shows as a tab, with one tab open below the strip. Done tasks are hidden."
    ))
    #expect(try chip(nil, layout: "outline") == nil)
    #expect(try chip(#"{"show":[]}"#) == nil)
    // A list with no view names nothing.
    #expect(ListInView.chip(of: "garden", in: try garden()) == nil)
}

@Test func aResultShowsItsValuesInTheShownFieldsAsTheMacsRowDetails() throws {
    let s = try garden()
    let beans = try #require(s.nodes["beans"]), roses = try #require(s.nodes["roses"]), hedge = try #require(s.nodes["hedge"])
    let october8 = try #require(DateLabel.text("2026-10-08", show: .day))
    let october1 = try #require(DateLabel.text("2026-10-01", show: .day))
    // An option by its text, a date written as text by its label, a field's values joined by commas.
    #expect(ListInView.details(of: beans, fields: ["stage", "due", "owner"], in: s) == "Doing · \(october8) · Ana, Rui")
    // In the view's order; a Date value's node by its field's Show; a blank value and a field with none left out.
    #expect(ListInView.details(of: roses, fields: ["owner", "blank", "due"], in: s) == october1)
    #expect(ListInView.details(of: hedge, fields: ["stage", "due"], in: s) == nil)
    // A field the snapshot doesn't list shows nothing, as the Mac's shows nothing for one in the trash.
    #expect(ListInView.details(of: beans, fields: ["gone", "stage"], in: s) == "Doing")
}

@Test func eachRowKnowsTheListItStandsIn() throws {
    let s = try garden(view: #"{"paths":true}"#)
    let rows = Outline.rows(of: "home", in: s, open: ["/1:jobs", "/0:garden"])
    #expect(rows.filter { $0.list == "jobs" }.map(\.node) == ["beans", "roses", "hedge", "shed", "pot"])
    #expect(rows.first { $0.node == "garden" }?.list == "home")
    #expect(rows.first { $0.node == "beds" }?.list == "garden")
    #expect(Outline.document(of: "home", in: s).first { $0.node == "garden" }?.list == "home")
    // A search's results show their paths; a plain list's rows never do, as on the Mac.
    #expect(ListInView.showsPath("jobs", in: s))
    let plain = try garden(view: #"{"paths":true}"#, list: "beds")
    #expect(!ListInView.showsPath("beds", in: plain))
    #expect(!ListInView.showsPath(nil, in: plain))
}

@Test func aResultsPathWalksThroughALibraryAndFavoritesLastAndNamesNeither() throws {
    let index = SearchIndex.build(try garden())
    #expect(index.crumbs(of: "beans") == ["Home", "Garden", "Beds"])
    // In the Library alone, and in the Library and pinned: the path is the Library alone, which draws nothing.
    #expect(index.crumbs(of: "hedge") == nil)
    #expect(index.crumbs(of: "shed") == nil)
    // Pinned and kept under a node of the Library: its place, never Favorites.
    #expect(index.crumbs(of: "pot") == ["Library", "Fix the shed", "The corner"])
}

@Test func aLongPathKeepsItsLastCrumbsWhole() {
    #expect(ListInView.pathLines(["Home", "Garden"]) == ["Home › Garden"])
    #expect(ListInView.pathLines(["Home", "Garden", "Beds", "North"]) == [
        "Home › Garden › Beds › North",
        "… › Garden › Beds › North",
        "… › Beds › North",
    ])
}

// Group headings (backlog #1792), as the Mac's `groupOf` and `GroupHead` make them.

private func entries(_ ids: [String], parent: String = "", list: String? = "jobs") -> [GroupHeads.Entry] {
    ids.enumerated().map { .init(id: "\(parent)/\($0):\($1)", node: $1, parent: parent, list: list) }
}

/// The headings of `list`'s entries, the value blocks read as the phone reads them.
private func headings(_ list: [GroupHeads.Entry], in s: GraphSnapshot) -> [String: GroupHeads.Heading] {
    GroupHeads.headings(of: list, in: s, own: Derived.ownValues(in: s))
}

@Test func aHeadingFallsBeforeTheFirstResultAndWhereTheValueChanges() throws {
    let s = try garden(view: #"{"group":"stage"}"#)
    let list = entries(["beans", "roses", "hedge", "shed", "pot"])
    let heads = headings(list, in: s)
    // Beans hold Stage "doing", a node; the other four hold none and stand in one group.
    #expect(heads.keys.sorted() == [list[0].id, list[1].id])
    #expect(heads[list[0].id] == .init(key: "doing", label: "Doing", node: "doing"))
    #expect(heads[list[1].id] == .init(key: "", label: "No Stage", node: nil))
}

@Test func aSearchWithNoGroupHasNoHeadings() throws {
    let s = try garden(view: #"{"sort":{"by":"text"}}"#)
    #expect(headings(entries(["beans", "roses"]), in: s).isEmpty)
    #expect(headings(entries(["beans"], list: nil), in: s).isEmpty)
}

@Test func aNodeValueHeadsAsItsNodeAndAMultiValueFieldGroupsByItsFirstValue() throws {
    let s = try garden(view: #"{"group":"owner"}"#)
    let heads = headings(entries(["beans", "roses"]), in: s)
    #expect(heads["/0:beans"] == .init(key: "ana", label: "Ana", node: "ana"))
    #expect(heads["/1:roses"]?.label == "No Owner")
}

@Test func aDatesHeadingReadsAsTheFieldsLabelAndGroupsAsText() throws {
    let s = try garden(view: #"{"group":"due"}"#)
    let beans = try #require(s.nodes["beans"])
    let roses = try #require(s.nodes["roses"])
    // A date typed as text reads as its field's Show setting; a date node reads as its text and opens nothing.
    let typed = GroupHeads.heading(of: beans, field: "due", in: s, own: [])
    #expect(typed.node == nil)
    #expect(typed.label == DateLabel.text("2026-10-08", show: .day))
    #expect(typed.key == "text:" + typed.label)
    let node = GroupHeads.heading(of: roses, field: "due", in: s, own: [])
    let label = try #require(DateLabel.text("2026-10-01", show: .day))
    #expect(node == .init(key: "text:" + label, label: label, node: nil))
}

@Test func aFieldWithNoNameSaysNoValueAndEachListHeadsItsOwnFirstResult() throws {
    let s = try garden(view: #"{"group":"blank"}"#)
    #expect(GroupHeads.heading(of: try #require(s.nodes["hedge"]), field: "blank", in: s, own: []).label == "No value")
    // Results of an open search row stand in their own list: a heading for it, none carried over.
    let list = entries(["beans", "hedge"]) + entries(["hedge"], parent: "/0:jobs")
    let heads = headings(list, in: s)
    #expect(heads.count == 2)
    #expect(heads["/0:beans"]?.label == "No value")
    #expect(heads["/0:jobs/0:hedge"]?.label == "No value")
    #expect(heads["/1:hedge"] == nil)
}

@Test func aYesNoValueReadsYesOrNoInAHeadingAndAShownField() throws {
    let s = try garden()
    #expect(ListInView.text(of: "true", field: "watered", in: s) == "Yes")
    #expect(ListInView.text(of: "false", field: "watered", in: s) == "No")
}

// A plain list's view (backlog #1803): the Mac has ordered its rows; the phone heads each group,
// shows the fields the view shows, and names the view in the chip, the filter among it.

/// Errands under Home, each with its city typed as text, so each holds a value block of its own
/// (`l1` to `l4`): two in Lisboa, one in Porto, one in a Porto a second errand also names
/// (`shared`), and one with none, in the order the Mac's view gave them. `view`, `layout` and
/// `filter` go on the list.
private func errands(view: String, layout: String? = nil, filter: String? = nil) throws -> GraphSnapshot {
    let layoutKey = layout.map { #","layout":"\#($0)""# } ?? ""
    let filterKey = filter.map { #","filter":\#($0)"# } ?? ""
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"home","library":"lib","calendar":"cal","tags":"tags","pinned":[]},"days":{},"tags":{},
     "fields":{"city":{"name":"City","type":"free","multi":false}},
     "nodes":{
       "home":{"title":"Home","created":1,"updated":1,"rows":[{"id":"errands"}]},
       "lib":{"title":"Library","created":1,"updated":1},
       "errands":{"title":"Errands","created":2,"updated":2,"rows":[{"id":"seeds"},{"id":"books"},{"id":"parcel"},{"id":"keys"},{"id":"vet"}]\(layoutKey)\(filterKey),"view":\(view)},
       "seeds":{"title":"Buy seeds","created":3,"updated":3,"fields":[{"field":"city","values":["l1"]}]},
       "books":{"title":"Return the books","created":3,"updated":3,"fields":[{"field":"city","values":["l2"]}]},
       "parcel":{"title":"Post the parcel","created":3,"updated":3,"fields":[{"field":"city","values":["shared"]}]},
       "keys":{"title":"Cut the keys","created":3,"updated":3,"fields":[{"field":"city","values":["shared"]}]},
       "vet":{"title":"Call the vet","created":3,"updated":3},
       "l1":{"title":"Lisboa","created":3,"updated":3},
       "l2":{"title":"Lisboa","created":3,"updated":3},
       "shared":{"title":"Porto","created":3,"updated":3}
     }}
    """
    return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}

@Test func aValueBlockIsItsHoldersOwnWhenOneValueNamesItAndNoRowPlacesIt() throws {
    #expect(Derived.ownValues(in: try errands(view: #"{"group":"city"}"#)) == ["l1", "l2"])
    // An option a row places, and a node a row places, are nodes of their own.
    let own = Derived.ownValues(in: try garden())
    #expect(!own.contains("doing"))
    #expect(!own.contains("ana"))
    #expect(own.contains("d1"))
}

@Test func aPlainListHeadsEachGroupWhereTheMacDoesTheSameWordsAsOneGroup() throws {
    let s = try errands(view: #"{"group":"city"}"#)
    let rows = Outline.rows(of: "errands", in: s, open: [])
    let heads = headings(GroupHeads.entries(of: rows), in: s)
    // Lisboa typed on two rows is one group; a Porto two rows name is a node, which the heading opens.
    #expect(heads == [
        "/0:seeds": .init(key: "text:Lisboa", label: "Lisboa", node: nil),
        "/2:parcel": .init(key: "shared", label: "Porto", node: "shared"),
        "/4:vet": .init(key: "", label: "No City", node: nil),
    ])
    // A list with no group heads nothing.
    let sorted = try errands(view: #"{"sort":{"by":"text"}}"#)
    #expect(headings(GroupHeads.entries(of: Outline.rows(of: "errands", in: sorted, open: [])), in: sorted).isEmpty)
}

@Test func anOpenListsRowsHeadTheirOwnGroupsUnderTheirRow() throws {
    let s = try errands(view: #"{"group":"city"}"#)
    let rows = Outline.rows(of: "home", in: s, open: ["/0:errands"])
    let heads = headings(GroupHeads.entries(of: rows), in: s)
    #expect(heads.keys.sorted() == ["/0:errands/0:seeds", "/0:errands/2:parcel", "/0:errands/4:vet"])
}

@Test func aPlainListsRowsShowTheFieldsItsViewShows() throws {
    let s = try errands(view: #"{"show":["city"]}"#)
    let rows = Outline.rows(of: "errands", in: s, open: [])
    let details = rows.map { row in
        row.list.flatMap { s.nodes[$0]?.view }.flatMap { ListInView.details(of: s.nodes[row.node]!, fields: ListInView.shownFields($0), in: s) }
    }
    #expect(details == ["Lisboa", "Lisboa", "Porto", "Porto", nil])
}

@Test func aGroupedCardsListBreaksItsLinesWhereAGroupStarts() throws {
    #expect(Cards.lines(of: 5, columns: 2) == [0..<2, 2..<4, 4..<5])
    #expect(Cards.lines(of: 5, columns: 2, breaks: [0, 2, 3]) == [0..<2, 2..<3, 3..<5])
    #expect(Cards.lines(of: 3, columns: 3, breaks: [1]) == [0..<1, 1..<3])
    #expect(Cards.lines(of: 0, columns: 2).isEmpty)
    let s = try errands(view: #"{"group":"city"}"#, layout: "cards")
    // Two to a line: Lisboa's two, Porto's two, then the one with none, each group on lines of its own.
    let first = Outline.rows(of: "errands", in: s, open: [], width: 452)
    let heads = headings(GroupHeads.entries(of: first), in: s)
    #expect(heads.keys.sorted() == ["/0:seeds", "/2:parcel", "/4:vet"])
    let lines = Outline.rows(of: "errands", in: s, open: [], width: 452, breaks: Set(heads.keys))
    #expect(lines.map { $0.cards?.map(\.node) } == [["seeds", "books"], ["parcel", "keys"], ["vet"]])
    #expect(lines.allSatisfy { $0.list == "errands" })
    // One to a line, the heading falls on a line's first card either way.
    let narrow = Outline.rows(of: "errands", in: s, open: [], width: 353, breaks: Set(heads.keys))
    #expect(narrow.count == 5)
}

@Test func aPlainListsChipNamesItsLayoutViewAndFilterInTheMacsWords() throws {
    let filter = #"{"matched":1234,"total":2000,"shown":{"errands":["seeds"]}}"#
    let s = try errands(view: #"{"sort":{"by":"text","desc":true},"group":"city","hideDone":true,"show":["city"]}"#, layout: "cards", filter: filter)
    #expect(ListInView.chip(of: "errands", in: s) == .init(
        words: "Cards · Text ↓ · By City · Done hidden · Filtered: 1,234 of 2,000 · Shows City",
        said: "Each child shows as a card in a grid. Sorted by text, Z to A. Grouped by City. Done tasks are hidden. "
            + "1,234 of the 2,000 nodes under it match the filter, each shown under its parents. Each node shows City at the end of its line."
    ))
    // A filter alone, in the Mac's sentence for each count.
    let one = try errands(view: "{}", filter: #"{"matched":1,"total":5,"shown":{}}"#)
    #expect(ListInView.chip(of: "errands", in: one) == .init(words: "Filtered: 1 of 5", said: "1 of the 5 nodes under it matches the filter, shown under its parents."))
    let none = try errands(view: "{}", filter: #"{"matched":0,"total":1,"shown":{}}"#)
    #expect(ListInView.chip(of: "errands", in: none)?.said == "The node under it doesn’t match the filter.")
    #expect(ListInView.chip(of: "errands", in: try errands(view: #"{"group":"city"}"#, layout: "tabs"))?.words == "Tabs · By City")
}

@Test func theLibrarysFilterSaysWhatItKeepsOfTheLibrarysNodes() throws {
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"home","library":"lib","calendar":"cal","tags":"tags","pinned":[]},"days":{},"tags":{},"fields":{},
     "nodes":{"lib":{"title":"Library","created":1,"updated":1,"filter":{"matched":2,"total":12,"shown":{},"ownRows":true}}}}
    """
    let s = try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
    #expect(ListInView.chip(of: "lib", in: s) == .init(words: "Filtered: 2 of 12", said: "2 of the Library’s 12 nodes match the filter."))
}
