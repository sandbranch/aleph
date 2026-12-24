import Foundation
import Testing
@testable import Aleph

// A node's icon and its page's cover, as the snapshot carries them
// (docs/plans/page-icons-and-covers.md, part 5).

private func decode(_ json: String) throws -> SnapshotNode {
    try JSONDecoder().decode(SnapshotNode.self, from: Data(json.utf8))
}

private let project = #"{"title":"Project","created":0,"updated":0,"icon":"🧭","cover":"assets/ridge.jpg"}"#
private let plain = #"{"title":"Plain","created":0,"updated":0}"#

@Test func theSnapshotsIconAndCoverAreDecoded() throws {
    let node = try decode(project)
    #expect(node.icon == "🧭")
    #expect(node.cover == "assets/ridge.jpg")
    let none = try decode(plain)
    #expect(none.icon == nil && none.cover == nil)
}

@Test func aRowDrawsItsIconBeforeItsName() throws {
    let text = RowText.string(of: try decode(project), tags: [:])
    #expect(String(text.characters) == "🧭\u{00A0}Project")
}

@Test func aRowWithNoIconDrawsItsNameAlone() throws {
    #expect(String(RowText.string(of: try decode(plain), tags: [:]).characters) == "Plain")
}

@Test func theIconIsNoPartOfTheNameASearchMarks() throws {
    // A mark's offsets count the name's own text: the icon before it shifts none.
    let pieces = RowText.pieces(of: try decode(project), tags: [:], marks: [0..<3])
    var marked = ""
    for case .text(let a) in pieces {
        for run in a.runs where a[run.range].backgroundColor != nil { marked += String(a[run.range].characters) }
    }
    #expect(marked == "Pro")
}

@Test func aLinkDrawsItsTargetsIconBeforeIt() throws {
    let row = try decode(#"{"title":"See Project","created":0,"updated":0,"runs":[{"s":"See ","t":"text"},{"s":"Project","t":"link","id":"p"}]}"#)
    let text = RowText.string(of: row, tags: [:], linkIcon: { $0 == "p" ? "🧭" : nil })
    #expect(String(text.characters) == "See 🧭\u{00A0}Project")
}

@Test func aCoverPathStaysInsideTheFoldersAssets() {
    let folder = URL(filePath: "/ws")
    #expect(Cover.fileURL("assets/ridge.jpg", in: folder)?.path == "/ws/assets/ridge.jpg")
    #expect(Cover.fileURL("../secret.jpg", in: folder) == nil)
    #expect(Cover.fileURL("assets/../../secret.jpg", in: folder) == nil)
    #expect(Cover.fileURL("/etc/passwd", in: folder) == nil)
    #expect(Cover.fileURL("other/ridge.jpg", in: folder) == nil)
}

@Test func aCoverKeepsItsProportionsAndFillsTheBand() {
    #expect(Cover.shownHeight(of: CGSize(width: 400, height: 800), width: 400, band: 160) == 800)
    #expect(Cover.shownHeight(of: CGSize(width: 800, height: 100), width: 400, band: 160) == 160)
}

@Test func aPinnedNodeAndTheBarsTitleDrawTheIconBeforeTheName() throws {
    let node = try decode(project)
    #expect(RowText.titled(node.title, icon: node.icon) == "🧭\u{00A0}Project")
    // The same text a row draws before its name.
    #expect(RowText.titled(node.title, icon: node.icon) == String(RowText.string(of: node, tags: [:]).characters))
}

@Test func aNodeWithNoIconKeepsItsTitleInThePinnedListAndTheBar() throws {
    let node = try decode(plain)
    #expect(RowText.titled(node.title, icon: node.icon) == "Plain")
    #expect(RowText.titled("Plain", icon: "") == "Plain")
}
