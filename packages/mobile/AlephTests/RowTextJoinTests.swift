import CoreGraphics
import Foundation
import SwiftUI
import Testing
@testable import Aleph

// A row's text without tag chips, inline code or a web link's icon is one attributed string (backlog #1818). Texts
// joined by interpolation, `Text("\(a)\(b)")`, are a localized key whose format SwiftUI scans and looks up each time
// it lays the text out: a tenth of the main thread's work as a page opens, at four joins a row.

private func row(_ runs: String, task: String? = nil, tag: String? = nil) throws -> SnapshotNode {
    let done = task.map { #","task":""# + $0 + #"""# } ?? ""
    let tagged = tag.map { #","tags":[""# + $0 + #""]"# } ?? ""
    return try JSONDecoder().decode(SnapshotNode.self, from: Data((#"{"title":"","created":0,"updated":0"# + done + tagged + #","runs":["# + runs + "]}").utf8))
}

/// Everything a Text holds, as `dump` writes it: its storage's types name a localized key.
private func dumped(_ text: Text) -> String {
    var out = ""
    dump(text, to: &out)
    return out
}

private let plain = #"{"s":"Lunch with ","t":"text"},{"s":"Rosa","t":"link","id":"n1"},{"s":" by the ","t":"text"},{"s":"harbour","t":"text","em":["bold","italic"]}"#

@Test func aPlainRowsTextIsNoLocalizedKey() throws {
    let text = RowText.text(of: try row(plain), tags: [:], keys: RowFace.body.keys(at: .large))
    #expect(!dumped(text).contains("LocalizedTextStorage"))
}

@Test func aDoneTasksTextIsNoLocalizedKey() throws {
    let text = RowText.text(of: try row(plain, task: "done"), tags: [:])
    #expect(!dumped(text).contains("LocalizedTextStorage"))
}

// A row with a tag keeps its chips marked for `TagChipGrounds`, which one attributed string can't carry.
@Test func aTaggedRowsTextKeepsItsChips() throws {
    let node = try row(plain, tag: "errand")
    let text = RowText.text(of: node, tags: ["errand": Tag(id: "t1", color: "teal", extends: nil)])
    #expect(dumped(text).contains("TagChip"))
}

/// The text drawn at three pixels a point on white, as rows of RGBA bytes.
@MainActor
private func pixels(_ text: Text) throws -> [UInt8] {
    let view = text
        .font(Face.text(.body))
        .foregroundStyle(Color.black)
        .tint(Color.blue)
        .frame(width: 320, alignment: .leading)
        .padding(8)
        .background(Color.white)
    var bytes: [UInt8] = []
    ImageRenderer(content: view).render(rasterizationScale: 3) { size, draw in
        let width = Int(size.width * 3), height = Int(size.height * 3)
        bytes = [UInt8](repeating: 0, count: width * height * 4)
        bytes.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return }
            context.scaleBy(x: 3, y: 3)
            draw(context)
        }
    }
    // Something was drawn: the text's ink, darker than the white around it.
    #expect(bytes.contains { $0 < 128 })
    return bytes
}

// The one attributed string draws what the joined pieces drew, pixel for pixel.
@MainActor
@Test(arguments: [nil, "done"])
func aPlainRowDrawsAsItsPiecesDid(task: String?) throws {
    Face.register()
    let node = try row(plain, task: task)
    let keys = RowFace.body.keys(at: .large)
    let joined = RowText.pieces(of: node, tags: [:]).reduce(Text(verbatim: "")) { out, piece in
        guard case .text(let a) = piece else { return out }
        return Text("\(out)\(Text(RowFace.keyed(a, keys)))")
    }
    #expect(try pixels(RowText.text(of: node, tags: [:], keys: keys)) == pixels(joined))
}
