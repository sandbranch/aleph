import Foundation
import SwiftUI
import Testing
@testable import Aleph

// How a link looks from what its target is, as the desktop draws it (`link-tints.ts`,
// `.inline-link[data-trashed]`), and a node's icon in a field's value and a page's path.

private func node(_ title: String, tags: [String]? = nil, icon: String? = nil, rows: [String] = [], fields: String = "null") -> String {
    let tagList = tags.map { "[" + $0.map { "\"\($0)\"" }.joined(separator: ",") + "]" } ?? "null"
    let iconPart = icon.map { ",\"icon\":\"\($0)\"" } ?? ""
    let rowList = rows.map { "{\"id\":\"\($0)\"}" }.joined(separator: ",")
    return "{\"title\":\"\(title)\",\"created\":0,\"updated\":0,\"tags\":\(tagList),\"rows\":[\(rowList)],\"fields\":\(fields)\(iconPart)}"
}

private let looks: GraphSnapshot = {
    let json = """
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"home","library":"library","calendar":"calendar","tags":"tags","pinned":[]},
     "days":{},
     "tags":{"green":{"id":"t-green","color":"green"},"blue":{"id":"t-blue","color":"blue"},
             "grey":{"id":"t-grey","color":"neutral"},"plain":{"id":"t-plain"}},
     "fields":{"f-owner":{"name":"Owner","type":"free","multi":false}},
     "nodes":{
       "home":\(node("Home", rows: ["one", "two", "none", "grey", "plain", "holder"])),
       "library":\(node("Library")), "calendar":\(node("Calendar")), "tags":\(node("Tags")),
       "one":\(node("One", tags: ["green"], icon: "🧭")),
       "two":\(node("Two", tags: ["green", "blue"])),
       "none":\(node("None")),
       "grey":\(node("Grey", tags: ["grey"])),
       "plain":\(node("Plain", tags: ["plain"])),
       "t-green":\(node("green")), "t-blue":\(node("blue")),
       "holder":\(node("Holder", fields: "[{\"field\":\"f-owner\",\"values\":[\"one\",\"gone\"]}]"))
     }}
    """
    return try! JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
}()

private let tagOf = ["t-green": "green", "t-blue": "blue"]

private func look(_ id: String) -> LinkLook.Look {
    LinkLook.look(of: id, in: looks, tagOf: tagOf)
}

@Test func aLinkToANodeWithOneTagTakesThatTagsColour() {
    #expect(look("one") == .tinted(TagColors.tint("green")!))
}

@Test func aLinkToANodeWithTwoTagsTakesTheirBlend() {
    let blend = TagColors.blend([TagColors.tint("green")!, TagColors.tint("blue")!])
    #expect(look("two") == .tinted(blend))
    #expect(look("two") != look("one"))
}

@Test func aLinkToATagBlockTakesTheTagsOwnColour() {
    #expect(look("t-blue") == .tinted(TagColors.tint("blue")!))
}

@Test func aLinkToAnUntaggedNodeOrOneTaggedOnlyNeutralOrColourlessKeepsTheAccent() {
    #expect(look("none") == .accent)
    #expect(look("grey") == .accent)
    #expect(look("plain") == .accent)
}

@Test func aLinkToANodeTheSnapshotLacksIsTrashed() {
    #expect(look("gone") == .trashed)
}

@Test func aTrashedLinkIsStruckThroughFaintAndOpensNothing() {
    let run = SnapshotRun(s: "Old", em: nil, kind: .link(id: "gone"), formula: nil)
    let a = RowText.attributed(run, look: .trashed)
    #expect(a.runs.allSatisfy { a[$0.range].link == nil && a[$0.range].strikethroughStyle != nil })
}

@Test func aTintedLinkOpensItsNodeInItsOwnInk() {
    let run = SnapshotRun(s: "One", em: nil, kind: .link(id: "one"), formula: nil)
    let tinted = RowText.attributed(run, look: look("one"))
    let plain = RowText.attributed(run)
    #expect(tinted.runs.allSatisfy { tinted[$0.range].link == RowText.url(of: "one") && tinted[$0.range].foregroundColor != nil })
    #expect(plain.runs.allSatisfy { plain[$0.range].foregroundColor == nil })
}

@Test func aFieldsValueDrawsItsNodesIconBeforeIt() {
    let drawn = FieldsView.values(["one", "none"], field: "f-owner", in: looks, tagOf: tagOf)
    #expect(String(drawn.characters) == "🧭\u{00A0}One, None")
}

@Test func aPathsCrumbsCarryTheirNodesIcons() {
    let index = SearchIndex.build(looks)
    #expect(index.crumbs(of: "two") == ["Home"])
    #expect(index.shownCrumbs(of: "two") == ["Home"])
    // A page under a node with an icon shows the icon before its crumb.
    let nested = try! JSONDecoder().decode(GraphSnapshot.self, from: Data("""
    {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
     "roots":{"home":"home","library":"library","calendar":"calendar","tags":"tags","pinned":[]},
     "days":{},"tags":{},"fields":{},
     "nodes":{"home":\(node("Home", rows: ["a"])),"library":\(node("Library")),"calendar":\(node("Calendar")),"tags":\(node("Tags")),
              "a":\(node("Project", icon: "🧭", rows: ["b"])),"b":\(node("Step"))}}
    """.utf8))
    let nestedIndex = SearchIndex.build(nested)
    #expect(nestedIndex.crumbs(of: "b") == ["Home", "Project"])
    #expect(nestedIndex.shownCrumbs(of: "b") == ["Home", "🧭\u{00A0}Project"])
    #expect(nestedIndex.crumbItems(of: "b")?.map(\.icon) == [nil, "🧭"])
}
