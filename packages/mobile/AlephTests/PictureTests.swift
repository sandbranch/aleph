import Foundation
import Testing
@testable import Aleph

// A picture a row holds, drawn under its text (backlog #1771): which files are
// pictures, and the size one draws at and is decoded at.

private func decode(_ json: String) throws -> SnapshotNode {
    try JSONDecoder().decode(SnapshotNode.self, from: Data(json.utf8))
}

private func row(_ runs: String) throws -> SnapshotNode {
    try decode(#"{"title":"","created":0,"updated":0,"runs":["# + runs + "]}")
}

/// Two sizes the same to a thousandth of a point.
private func close(_ a: CGSize, _ b: CGSize) -> Bool {
    abs(a.width - b.width) < 0.001 && abs(a.height - b.height) < 0.001
}

@Test func theMacsPicturesThePhoneCanDrawArePictures() {
    for path in ["assets/a.png", "assets/b.JPG", "assets/c.jpeg", "assets/d.gif", "assets/e.webp", "assets/f.heic", "assets/g.avif"] {
        #expect(Picture.isPicture(path), "\(path)")
    }
}

@Test func otherFilesKeepTheirName() {
    // A video, a PDF and a kept page are files; iOS can't draw an SVG from a file.
    for path in ["assets/talk.mov", "assets/clip.mp4", "assets/paper.pdf", "assets/page.html", "assets/logo.svg", "assets/notes", "assets/.png", "assets/photo.png.zip"] {
        #expect(!Picture.isPicture(path), "\(path)")
    }
}

@Test func aRowsPicturesAreItsPictureRunsInOrderEachOnce() throws {
    let node = try row(#"""
    {"s":"Before ","t":"text"},{"s":"ridge.png","t":"file","path":"assets/ridge.png"},
    {"s":"paper.pdf","t":"file","path":"assets/paper.pdf"},{"s":"ridge.png","t":"file","path":"assets/ridge.png"},
    {"s":"lake.jpg","t":"file","path":"assets/lake.jpg"}
    """#)
    #expect(Picture.paths(of: node) == ["assets/ridge.png", "assets/lake.jpg"])
    #expect(Picture.paths(of: try decode(#"{"title":"Plain","created":0,"updated":0}"#)).isEmpty)
}

@Test func aWidePictureTakesTheColumnsWidthWithItsProportions() {
    #expect(close(Picture.shownSize(of: CGSize(width: 2000, height: 1000), column: 350), CGSize(width: 350, height: 175)))
}

@Test func aTallPictureStopsAtTheMacsCap() {
    #expect(close(Picture.shownSize(of: CGSize(width: 1000, height: 4000), column: 350), CGSize(width: 70, height: 280)))
}

@Test func aSmallPictureKeepsItsOwnSizeAPixelToAPoint() {
    #expect(close(Picture.shownSize(of: CGSize(width: 200, height: 100), column: 350), CGSize(width: 200, height: 100)))
}

@Test func aTinyPictureGrowsToTheFloorWithinTheColumn() {
    #expect(close(Picture.shownSize(of: CGSize(width: 48, height: 24), column: 350), CGSize(width: 96, height: 48)))
    // A column narrower than the floor holds it.
    #expect(close(Picture.shownSize(of: CGSize(width: 48, height: 24), column: 60), CGSize(width: 60, height: 30)))
    // The cap holds a thin, tall one: it keeps its proportions under the floor.
    #expect(close(Picture.shownSize(of: CGSize(width: 10, height: 1000), column: 350), CGSize(width: 2.8, height: 280)))
}

@Test func aSizeItCantReadDrawsNothing() {
    #expect(Picture.shownSize(of: .zero, column: 350) == .zero)
    #expect(Picture.shownSize(of: CGSize(width: 100, height: 100), column: 0) == .zero)
}

@Test func aPictureIsDecodedAtTheSizeItShows() {
    // Its longer side, in the screen's pixels.
    #expect(Picture.decodedPixels(shown: CGSize(width: 350, height: 175), scale: 3, of: CGSize(width: 2000, height: 1000)) == 1050)
    #expect(Picture.decodedPixels(shown: CGSize(width: 70, height: 280), scale: 3, of: CGSize(width: 1000, height: 4000)) == 840)
    // Never past its own pixels.
    #expect(Picture.decodedPixels(shown: CGSize(width: 200, height: 100), scale: 3, of: CGSize(width: 200, height: 100)) == 200)
    // Not laid out yet: nothing to decode.
    #expect(Picture.decodedPixels(shown: .zero, scale: 3, of: CGSize(width: 200, height: 100)) == 0)
}
