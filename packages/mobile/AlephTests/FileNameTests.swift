import Foundation
import Testing
@testable import Aleph

// A file's name in a row's text (backlog #1771): the Mac draws it as a chip with
// room on either side, so the phone gives it the space a sentence leaves out.

private func row(_ runs: String) throws -> SnapshotNode {
    try JSONDecoder().decode(SnapshotNode.self, from: Data((#"{"title":"","created":0,"updated":0,"runs":["# + runs + "]}").utf8))
}

private func text(_ node: SnapshotNode, from: Int = 0) -> String {
    String(RowText.string(of: node, tags: [:], from: from).characters)
}

@Test func aNameTypedAgainstAWordGetsItsSpace() throws {
    let sentence = try row(#"""
    {"s":"Compare it with the draft","t":"text"},{"s":"plan.png","t":"file","path":"assets/plan.png"},{"s":". Then decide","t":"text"}
    """#)
    #expect(text(sentence) == "Compare it with the draft plan.png. Then decide")
    let after = try row(#"{"s":"shot.png","t":"file","path":"assets/shot.png"},{"s":"after","t":"text"}"#)
    #expect(text(after) == "shot.png after")
}

@Test func twoNamesSideBySideGetOneSpaceBetween() throws {
    let pair = try row(#"{"s":"one.png","t":"file","path":"assets/one.png"},{"s":"two.png","t":"file","path":"assets/two.png"}"#)
    #expect(text(pair) == "one.png two.png")
}

@Test func aNameWithItsSpacesOrInBracketsStaysAsItIs() throws {
    let spaced = try row(#"{"s":"See ","t":"text"},{"s":"clip.mov","t":"file","path":"assets/clip.mov"},{"s":" here","t":"text"}"#)
    #expect(text(spaced) == "See clip.mov here")
    let bracketed = try row(#"{"s":"(","t":"text"},{"s":"clip.mov","t":"file","path":"assets/clip.mov"},{"s":")","t":"text"}"#)
    #expect(text(bracketed) == "(clip.mov)")
    let alone = try row(#"{"s":"clip.mov","t":"file","path":"assets/clip.mov"}"#)
    #expect(text(alone) == "clip.mov")
}

@Test func theRoomRule() {
    #expect(RowText.nameRoom(after: "r", before: ".") == (before: true, after: false))
    #expect(RowText.nameRoom(after: ":", before: "7") == (before: true, after: true))
    #expect(RowText.nameRoom(after: " ", before: " ") == (before: false, after: false))
    #expect(RowText.nameRoom(after: "“", before: "”") == (before: false, after: false))
    #expect(RowText.nameRoom(after: nil, before: nil) == (before: false, after: false))
}

@Test func aSearchMarksTheNameItselfWithTheSpacesAdded() throws {
    // The title the search reads has no space: "the draftplan.png. Next", the name at 9 to 17.
    let sentence = try row(#"{"s":"the draft","t":"text"},{"s":"plan.png","t":"file","path":"assets/plan.png"},{"s":". Next","t":"text"}"#)
    var marked = ""
    for case .text(let a) in RowText.pieces(of: sentence, tags: [:], marks: [9..<17]) {
        for run in a.runs where a[run.range].backgroundColor != nil { marked += String(a[run.range].characters) }
    }
    #expect(marked == "plan.png")
    // Cut inside the text before it, the name keeps its space.
    #expect(text(sentence, from: 4) == "…draft plan.png. Next")
}
