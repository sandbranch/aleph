import Foundation
import UIKit
import Testing
@testable import Aleph

// A web link's card on the phone (backlog #1772): the snapshot's
// `linkPreviews` decoded, or left out by a snapshot from before them; a row's
// text kept as the file holds it, as on the Mac; and a card for each web link
// whose page the snapshot carries. Its picture (#1788): a file in the folder's
// `.aleph/link-pictures/` alone, drawn at the Mac's size at the card's right,
// and the card as it was without one while its file is missing.

private let gardens = "https://example.org/gardens"
private let signIn = "https://example.org/in"
private let picture = ".aleph/link-pictures/0123456789abcdef0123456789abcdef.jpg"

/// A snapshot of invented rows: a page's address alone, as pasted, and as
/// written without its scheme; a link you labelled; links in a sentence; and an
/// address whose page the snapshot doesn't carry.
private let json = """
{
  "version": 1, "writtenAt": 0, "orgSha256": "", "resultsSha256": "",
  "roots": { "home": "home", "library": "home", "calendar": "home", "tags": "home", "pinned": [] },
  "days": {}, "tags": {}, "fields": {},
  "nodes": {
    "home": { "title": "Home", "created": 0, "updated": 0 },
    "alone": { "title": "\(gardens)", "created": 0, "updated": 0,
      "runs": [{ "t": "web", "s": "\(gardens)", "href": "\(gardens)" }] },
    "noScheme": { "title": "example.org/gardens", "created": 0, "updated": 0,
      "runs": [{ "t": "web", "s": "example.org/gardens", "href": "\(gardens)" }] },
    "labelled": { "title": "My notes", "created": 0, "updated": 0,
      "runs": [{ "t": "web", "s": "My notes", "href": "\(gardens)" }] },
    "sentence": { "title": "Read \(signIn), then \(gardens) and \(gardens)", "created": 0, "updated": 0,
      "runs": [
        { "t": "text", "s": "Read " }, { "t": "web", "s": "\(signIn)", "href": "\(signIn)" },
        { "t": "text", "s": ", then " }, { "t": "web", "s": "\(gardens)", "href": "\(gardens)" },
        { "t": "text", "s": " and " }, { "t": "web", "s": "\(gardens)", "href": "\(gardens)" }
      ] },
    "signInAlone": { "title": "\(signIn)", "created": 0, "updated": 0,
      "runs": [{ "t": "web", "s": "\(signIn)", "href": "\(signIn)" }] },
    "uncarried": { "title": "https://example.org/other", "created": 0, "updated": 0,
      "runs": [{ "t": "web", "s": "https://example.org/other", "href": "https://example.org/other" }] }
  },
  "linkPreviews": {
    "\(gardens)": { "title": "Notes on gardens", "siteName": "Example Journal", "picture": "\(picture)" },
    "\(signIn)": {}
  }
}
"""

private let snapshot = try! JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
private let pages = snapshot.linkPreviews ?? [:]
private func row(_ id: String) -> SnapshotNode { snapshot.nodes[id]! }
private func drawn(_ id: String, marks: [Range<Int>] = []) -> String {
    String(RowText.string(of: row(id), tags: [:], marks: marks).characters)
}

@Test func theCardsPagesDecodeByAddress() {
    #expect(snapshot.linkPreviews == [
        gardens: LinkPreview(title: "Notes on gardens", siteName: "Example Journal", picture: picture),
        signIn: LinkPreview(title: nil, siteName: nil),
    ])
}

@Test func aSnapshotFromBeforeTheCardsDecodesWithNone() throws {
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let fixture = try JSONDecoder().decode(GraphSnapshot.self, from: try Data(contentsOf: root.appending(path: "shared/fixtures/snapshot.json")))
    #expect(fixture.linkPreviews == nil)
    // Its web link draws as before: its own text, no card.
    let step = try #require(fixture.nodes.values.first { $0.title == "See Ana run pnpm backlog and this, on the site" })
    #expect(LinkCards.addresses(of: step, pages: fixture.linkPreviews ?? [:]).isEmpty)
    #expect(String(RowText.string(of: step, tags: fixture.tags).characters).hasSuffix("on the site"))
}

@Test func aRowKeepsTheTextItsFileHoldsAndItsIconWhenItsPageIsCarried() {
    // The Mac writes a page's title into the file when it labels a link, so the
    // row shows the file's text, and the title stays in the card.
    #expect(drawn("alone") == gardens)
    #expect(drawn("noScheme") == "example.org/gardens")
    #expect(drawn("labelled") == "My notes")
    #expect(drawn("sentence") == "Read \(signIn), then \(gardens) and \(gardens)")
    #expect(drawn("signInAlone") == signIn)
    // The site's icon still stands before the link, which still opens the address.
    let pieces = RowText.pieces(of: row("alone"), tags: [:])
    #expect(pieces.first == .icon(href: gardens))
    guard case .text(let link) = pieces[1] else { Issue.record("no link after the icon"); return }
    #expect(link.runs.first?.link == URL(string: gardens))
}

@Test func aRowHasACardForEachWebLinkWhosePageIsCarriedOnceInTheTextsOrder() {
    #expect(LinkCards.addresses(of: row("sentence"), pages: pages) == [signIn, gardens])
    #expect(LinkCards.addresses(of: row("alone"), pages: pages) == [gardens])
    #expect(LinkCards.addresses(of: row("labelled"), pages: pages) == [gardens])
    #expect(LinkCards.addresses(of: row("uncarried"), pages: pages).isEmpty)
    #expect(LinkCards.addresses(of: row("home"), pages: pages).isEmpty)
    #expect(LinkCards.addresses(of: row("alone"), pages: [:]).isEmpty)
}

@Test func aCardNamesTheSitesOwnNameOrTheAddressesHost() {
    #expect(LinkCards.site(of: gardens, page: pages[gardens]!) == "Example Journal")
    #expect(LinkCards.site(of: "https://www.example.org/in", page: LinkPreview()) == "example.org")
}

@Test func aCardsPictureIsAFileInTheFoldersLinkPicturesAlone() {
    let folder = URL(filePath: "/tmp/a workspace")
    #expect(LinkCards.pictureURL(of: pages[gardens]!, in: folder) == folder.appending(path: picture))
    #expect(LinkCards.pictureURL(of: pages[signIn]!, in: folder) == nil)
    // The snapshot is a file anyone can edit: a path anywhere else opens nothing.
    for path in [
        "/Users/someone/picture.jpg", "assets/picture.jpg", ".aleph/snapshot.json",
        ".aleph/link-pictures/../snapshot.json", ".aleph/link-pictures/..", ".aleph/link-pictures/a/b.jpg",
        ".aleph/link-pictures/a\\b.jpg", ".aleph/link-pictures/", "../.aleph/link-pictures/a.jpg",
    ] {
        #expect(LinkCards.pictureURL(of: LinkPreview(title: "A page", picture: path), in: folder) == nil, "\(path)")
    }
}

@Test func aCardHoldsItsPicturesBoxUntilTheFileIsMissingOrUnreadable() {
    // Looked for, downloaded or drawn: the box keeps its place, so the card doesn't jump.
    #expect(LinkCards.holdsPicture(nil))
    #expect(LinkCards.holdsPicture(.downloading))
    #expect(LinkCards.holdsPicture(.ready(CGSize(width: 288, height: 192))))
    // Missing or unreadable: the card as it is with no picture.
    #expect(!LinkCards.holdsPicture(.missing))
    #expect(!LinkCards.holdsPicture(.unreadable))
}

@Test func aCardsPictureTakesTheMacsBoxAndIsDecodedAtItsSize() {
    // The Mac's 96 by 64 at the card's right, its corner and the room before it.
    #expect(LinkCards.pictureSize == CGSize(width: 96, height: 64))
    #expect(LinkCards.pictureCorner == 7)
    #expect(LinkCards.pictureGap == 8)
    // The file is shrunk at three pixels a point: decoded whole on a 3x screen, at two thirds on a 2x one.
    #expect(LinkCards.picturePixels(scale: 3) == 288)
    #expect(LinkCards.picturePixels(scale: 2) == 192)
}

@Test func aCardsPictureIsDrawnFromItsFileOffTheMainThread() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "link-card-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let url = try #require(LinkCards.pictureURL(of: pages[gardens]!, in: folder))
    // Missing: the card stays as it is.
    #expect(await PictureLoader.shared.find(url) == .missing)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let drawn = UIGraphicsImageRenderer(size: CGSize(width: 288, height: 192), format: { let f = UIGraphicsImageRendererFormat(); f.scale = 1; return f }()).image { context in
        UIColor.systemTeal.setFill()
        context.fill(CGRect(x: 0, y: 0, width: 288, height: 192))
    }
    try #require(drawn.jpegData(compressionQuality: 0.8)).write(to: url)
    #expect(await PictureLoader.shared.find(url) == .ready(CGSize(width: 288, height: 192)))
    let image = try #require(await PictureLoader.shared.image(url, pixels: LinkCards.picturePixels(scale: 3)))
    #expect(image.size == CGSize(width: 288, height: 192))
}
