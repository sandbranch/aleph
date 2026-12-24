import Foundation
import Testing
@testable import Aleph

// The files a row holds that draw under it (backlog #1771): which kind each
// file is, the size each kind draws at, and the key its drawing is kept by.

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

@Test func theMacsVideosAreVideos() {
    for path in ["assets/a.mp4", "assets/b.M4V", "assets/c.mov", "assets/d.webm", "assets/e.ogv"] {
        #expect(Figure.kind(of: path) == .video, "\(path)")
    }
}

@Test func aPDFIsAPDF() {
    #expect(Figure.kind(of: "assets/paper.pdf") == .pdf)
    #expect(Figure.kind(of: "assets/Scan 2026.PDF") == .pdf)
}

@Test func aKeptPagesCopyIsAKeptPage() {
    #expect(Figure.kind(of: "assets/reading-tide-tables.html") == .page)
    #expect(Figure.kind(of: "assets/Old Page.HTM") == .page)
}

@Test func picturesStayPicturesAndOtherFilesDrawNothing() {
    #expect(Figure.kind(of: "assets/ridge.png") == .picture)
    #expect(Figure.kind(of: "assets/HEAD.JPG") == .picture)
    for path in ["assets/notes.txt", "assets/song.mp3", "assets/logo.svg", "assets/notes", "assets/.mov", "assets/clip.mov.zip"] {
        #expect(Figure.kind(of: path) == nil, "\(path)")
    }
}

@Test func aRowsFiguresAreItsFileRunsInOrderEachOnce() throws {
    let node = try row(#"""
    {"s":"Before ","t":"text"},{"s":"talk.mov","t":"file","path":"assets/talk.mov"},
    {"s":"notes.txt","t":"file","path":"assets/notes.txt"},{"s":"ridge.png","t":"file","path":"assets/ridge.png"},
    {"s":"talk.mov","t":"file","path":"assets/talk.mov"},{"s":"paper.pdf","t":"file","path":"assets/paper.pdf"},
    {"s":"Reading tide tables","t":"file","path":"assets/reading-tide-tables.html"}
    """#)
    #expect(Figure.items(of: node) == [
        Figure.Item(path: "assets/talk.mov", kind: .video, label: "talk.mov"),
        Figure.Item(path: "assets/ridge.png", kind: .picture, label: "ridge.png"),
        Figure.Item(path: "assets/paper.pdf", kind: .pdf, label: "paper.pdf"),
        // A kept page's copy carries the page's title as its label, which its card shows.
        Figure.Item(path: "assets/reading-tide-tables.html", kind: .page, label: "Reading tide tables"),
    ])
    #expect(Figure.items(of: try decode(#"{"title":"Plain","created":0,"updated":0}"#)).isEmpty)
}

@Test func aVideoTakesTheMacsWidthOrTheColumnsWithItsProportions() {
    // A phone's column is narrower than the Mac's 480 points: the video takes it whole.
    #expect(close(Figure.shownSize(.video, of: CGSize(width: 1920, height: 1080), column: 350), CGSize(width: 350, height: 196.875)))
    // A wider column holds it at the Mac's width.
    #expect(close(Figure.shownSize(.video, of: CGSize(width: 1920, height: 1080), column: 700), CGSize(width: 480, height: 270)))
    // A portrait video stops at a picture's height, 280, its proportions kept (backlog #1796).
    #expect(close(Figure.shownSize(.video, of: CGSize(width: 1080, height: 1920), column: 360), CGSize(width: 157.5, height: 280)))
    #expect(close(Figure.shownSize(.video, of: CGSize(width: 1080, height: 1920), column: 360), Picture.shownSize(of: CGSize(width: 1080, height: 1920), column: 360)))
    #expect(Figure.shownSize(.video, of: CGSize(width: 1080, height: 1920), column: 360).height == Picture.maxHeight)
    // A small video still takes the width: the Mac sizes a video by its figure, never by its pixels.
    #expect(close(Figure.shownSize(.video, of: CGSize(width: 160, height: 90), column: 350), CGSize(width: 350, height: 196.875)))
    #expect(Figure.shownSize(.video, of: .zero, column: 350) == .zero)
}

@Test func aPDFsFirstPageTakesTheMacsWidthOrTheColumnsWithItsProportions() {
    let a4 = CGSize(width: 595, height: 842)
    // On a phone, the column's width; the page keeps its shape, as the Mac's figure does.
    #expect(close(Figure.shownSize(.pdf, of: a4, column: 350), CGSize(width: 350.0, height: 350.0 * 842 / 595)))
    // A wider column holds it at the Mac's 420 points.
    #expect(close(Figure.shownSize(.pdf, of: a4, column: 700), CGSize(width: 420.0, height: 420.0 * 842 / 595)))
    // A landscape slide too.
    #expect(close(Figure.shownSize(.pdf, of: CGSize(width: 960, height: 540), column: 350), CGSize(width: 350, height: 196.875)))
    #expect(Figure.shownSize(.pdf, of: .zero, column: 350) == .zero)
}

@Test func aPDFsPageIsDrawnAtTheScreensPixelsAndAPosterNoLargerThanItsVideo() {
    // A page is drawn from its shapes: the longer side it shows, in the screen's pixels.
    #expect(Figure.drawnPixels(.pdf, shown: CGSize(width: 350, height: 495), scale: 3, of: CGSize(width: 595, height: 842)) == 1485)
    // A poster takes no more pixels than the video has.
    #expect(Figure.drawnPixels(.video, shown: CGSize(width: 350, height: 196.875), scale: 3, of: CGSize(width: 640, height: 360)) == 640)
    #expect(Figure.drawnPixels(.video, shown: CGSize(width: 350, height: 196.875), scale: 3, of: CGSize(width: 1920, height: 1080)) == 1050)
    // Not laid out yet: nothing to draw.
    #expect(Figure.drawnPixels(.pdf, shown: .zero, scale: 3, of: CGSize(width: 595, height: 842)) == 0)
}

@Test func aPicturesSizeIsStillThePicturesRule() {
    #expect(close(Figure.shownSize(.picture, of: CGSize(width: 1000, height: 4000), column: 350), Picture.shownSize(of: CGSize(width: 1000, height: 4000), column: 350)))
}

@Test func aPostersKeyIsItsFileWithAMarkAndThePictureKeepsItsOwn() throws {
    let folder = URL(filePath: "/tmp/Work space/assets", directoryHint: .isDirectory)
    let video = folder.appending(path: "clip #1 final.mov")
    let poster = Figure.cacheKey(video, .video)
    #expect(poster != video)
    #expect(poster.fragment == "poster")
    // The file's own name, spaces and number sign kept, is still the key's path.
    #expect(poster.path(percentEncoded: false) == video.path(percentEncoded: false))
    let picture = folder.appending(path: "ridge.png")
    #expect(Figure.cacheKey(picture, .picture) == picture)
    // A PDF's first page has its own mark, apart from a poster's.
    let paper = folder.appending(path: "paper.pdf")
    #expect(Figure.cacheKey(paper, .pdf).fragment == "page-1")
    #expect(Figure.cacheKey(paper, .pdf).path(percentEncoded: false) == paper.path(percentEncoded: false))
}

@Test func aVideosLengthReadsAsAPlayerShowsIt() {
    #expect(Figure.duration(12) == "0:12")
    #expect(Figure.duration(11.6) == "0:12")
    #expect(Figure.duration(245) == "4:05")
    #expect(Figure.duration(3725) == "1:02:05")
    #expect(Figure.duration(.nan) == nil)
    #expect(Figure.duration(-1) == nil)
}

@Test func eachKindsLinesNameItByWhatItIs() {
    #expect(PictureWords.line(for: .downloading, kind: .video) == "iCloud is still downloading this video…")
    #expect(PictureWords.line(for: .missing, kind: .video) == "This video isn’t in the workspace folder.")
    #expect(PictureWords.line(for: .unreadable, kind: .video) == "Aleph on iPhone can’t play this video.")
    #expect(PictureWords.line(for: .ready(CGSize(width: 1, height: 1)), kind: .video) == nil)
    #expect(PictureWords.line(for: .missing, kind: .pdf) == "This PDF isn’t in the workspace folder.")
    #expect(PictureWords.line(for: .unreadable, kind: .pdf) == "Aleph on iPhone can’t show this PDF.")
    #expect(PictureWords.line(for: .downloading, kind: .pdf) == "iCloud is still downloading this PDF…")
    #expect(PictureWords.line(for: .missing, kind: .page) == "This kept page isn’t in the workspace folder.")
    #expect(PictureWords.line(for: .downloading, kind: .page) == "iCloud is still downloading this kept page…")
    #expect(PictureWords.line(for: .ready(.zero), kind: .page) == nil)
    // A picture's lines are as they were.
    #expect(PictureWords.line(for: .missing) == "This picture isn’t in the workspace folder.")
}

@Test func aKeptPagesAddressIsTheBaseTheMacWritesFirstInItsHead() {
    // As Keep page writes the copy: its policy, then its `<base>`, the address's marks as entities.
    let head = #"<!doctype html>\n<html lang="en"><head><meta http-equiv="Content-Security-Policy" content="script-src 'none'"><base href="https://tides.example.org/articles/reading?ref=feed&amp;lang=en"><title>Reading</title>"#
    #expect(KeptPage.address(inHead: head) == "https://tides.example.org/articles/reading?ref=feed&lang=en")
    #expect(KeptPage.address(inHead: #"<HEAD><BASE target="_self" HREF='http://www.example.org/a'>"#) == "http://www.example.org/a")
    // No base, or one that isn't on the web, names no site.
    #expect(KeptPage.address(inHead: "<!doctype html><html><head><title>Plain</title>") == nil)
    #expect(KeptPage.address(inHead: #"<base href="file:///Users/someone/page.html">"#) == nil)
    #expect(KeptPage.address(inHead: "") == nil)
}

@Test func aKeptPagesCardNamesItsSiteThenItsCopy() {
    #expect(KeptPage.line(site: "tides.example.org") == "tides.example.org · Local copy")
    #expect(KeptPage.line(site: nil) == "Local copy")
}

@Test func theKeptPagesRulesBlockTheWebAndLetThroughWhatTheCopyCarries() throws {
    let rules = try #require(try JSONSerialization.jsonObject(with: Data(KeptPageRules.json.utf8)) as? [[String: [String: String]]])
    #expect(rules.first?["trigger"]?["url-filter"] == ".*")
    #expect(rules.first?["action"]?["type"] == "block")
    // Only what is no address on the web comes after, let through.
    let through = rules.dropFirst().compactMap { $0["trigger"]?["url-filter"] }
    #expect(through == ["^data:", "^about:"])
    #expect(rules.dropFirst().allSatisfy { $0["action"]?["type"] == "ignore-previous-rules" })
}
