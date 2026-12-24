import CoreGraphics
import Foundation
import SwiftUI
import Testing
@testable import Aleph

// Inline code's ground (backlog #1823), as the Mac draws `code.inline-code`
// (`packages/desktop/src/styles/outliner.css`): as tall as the code face's
// own line, its corners round, and room on each side of the code.

private func row(_ runs: String) throws -> SnapshotNode {
    try JSONDecoder().decode(SnapshotNode.self, from: Data((#"{"title":"","created":0,"updated":0,"runs":["# + runs + "]}").utf8))
}

private let sentence = #"{"s":"HOLD ","t":"text"},{"s":"0123","t":"code"},{"s":" HOLD","t":"text"}"#

// The code is marked with its span for the renderer and paints no background
// of its own; the row's text keeps the code as it is, with no room added, so
// a search's marks and what VoiceOver says are unchanged.
@Test func inlineCodeIsMarkedForItsGround() throws {
    let node = try row(#"{"s":"run ","t":"text"},{"s":"pnpm","t":"code"},{"s":" or ","t":"text"},{"s":"make","t":"code"}"#)
    let text = RowText.string(of: node, tags: [:])
    #expect(String(text.characters) == "run pnpm or make")
    let spans = text.runs[CodeSpanKey.self].compactMap { mark, range in mark.map { ($0.index, String(text[range].characters)) } }
    #expect(spans.map(\.0) == [1, 3])
    #expect(spans.map(\.1) == ["pnpm", "make"])
    #expect(text.runs.allSatisfy { $0.backgroundColor == nil })
    #expect(Spoken.text(of: node) == "run pnpm or make")
}

// Two spans on a line keep a ground each.
@Test func twoCodeSpansKeepAGroundEach() {
    let spans = TagChipGrounds.spans([
        (CodeSpan(index: 1), CGRect(x: 10, y: 0, width: 20, height: 20)),
        (nil, CGRect(x: 30, y: 0, width: 10, height: 20)),
        (CodeSpan(index: 3), CGRect(x: 40, y: 0, width: 20, height: 20)),
        (CodeSpan(index: 3), CGRect(x: 60, y: 0, width: 4, height: 20)),
    ])
    #expect(spans.map(\.0.index) == [1, 3])
    #expect(spans.map(\.1.minX) == [10, 40])
    #expect(spans.map(\.1.maxX) == [30, 64])
}

// From the pixels, at three pixels a point, in both themes: the ground is as
// tall as the Mac's at the same text size (Geist Mono's line, 1.3 em, of its
// code at 0.92 of the text), within 0.75 pt; its middle sits on the middle of
// the row's capitals within 0.75 pt; its corners are round; and the code has
// the Mac's room on each side, 0.22 em of the code, the same on both.
@MainActor
@Test(arguments: [ColorScheme.light, .dark])
func inlineCodeSitsOnItsGroundByThePixels(scheme: ColorScheme) throws {
    Face.register()
    let light = scheme == .light
    let view = RowText.text(of: try row(sentence), tags: [:])
        .font(Face.text(.body))
        .foregroundStyle(light ? Color.black : Color.white)
        .textRenderer(TagChipGrounds())
        .padding(12)
        .background(light ? Color.white : Color.black)
        .environment(\.colorScheme, scheme)
    var drawn: CGImage?
    ImageRenderer(content: view).render(rasterizationScale: 3) { size, draw in
        guard let context = CGContext(
            data: nil, width: Int(size.width * 3), height: Int(size.height * 3), bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return }
        context.scaleBy(x: 3, y: 3)
        draw(context)
        drawn = context.makeImage()
    }
    let px = GroundPixels(try #require(drawn))
    let bg = px.at(0, 0)

    // The first word, the code's ground, the last word.
    let parts = px.stretches(join: 9) { $0.far(from: bg, by: 8) }
    #expect(parts.count == 3, "the words and the ground: \(parts)")
    guard parts.count == 3 else { return }
    let words = try #require(px.rows(in: parts[0]) { $0.far(from: bg, by: 60) })
    let ground = try #require(px.rows(in: parts[1]) { $0.far(from: bg, by: 8) })
    let column = parts[1]
    let tint = px.at(column.lowerBound + 2, ground.lowerBound + ground.count / 2)
    #expect(tint.far(from: bg, by: 8) && !tint.far(from: bg, by: 60), "the ground is a light wash")

    let body = UIFont.preferredFont(forTextStyle: .body).pointSize
    let code = UIFont.preferredFont(forTextStyle: .callout).pointSize
    func middle(_ r: ClosedRange<Int>) -> Double { Double(r.lowerBound + r.upperBound + 1) / 2 / 3 }
    let tall = Double(ground.count) / 3
    let mac = 1.3 * 0.92 * body
    #expect(abs(tall - mac) <= 0.75, "the ground is \(tall) pt, the Mac's \(mac)")
    #expect(abs(middle(ground) - middle(words)) <= 0.75, "the ground's middle \(middle(ground)), the capitals' \(middle(words))")
    #expect(!px.at(column.lowerBound, ground.lowerBound).far(from: bg, by: 8), "the top left corner is round")
    #expect(!px.at(column.upperBound, ground.upperBound).far(from: bg, by: 8), "the bottom right corner is round")

    // The code's ink in the ground, and the room on each side of it.
    let ink = try #require(px.columns(in: column, within: ground) { $0.far(from: tint, by: 60) })
    let left = Double(ink.lowerBound - column.lowerBound) / 3
    let right = Double(column.upperBound - ink.upperBound) / 3
    let room = 0.22 * code
    #expect(left >= room - 0.25 && right >= room - 0.25, "room \(left) and \(right) pt, the Mac's \(room) and the digits' bearings")
    #expect(left <= room + 1.5 && right <= room + 1.5, "room \(left) and \(right) pt")
    #expect(abs(left - right) <= 0.75, "room \(left) and \(right) pt")
}

/// A rendered image's pixels, to read ink from.
private struct GroundPixels {
    let width: Int
    let height: Int
    private let bytes: [UInt8]

    init(_ image: CGImage) {
        width = image.width
        height = image.height
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let context = CGContext(
            data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        self.bytes = bytes
    }

    struct RGB {
        let r, g, b: Double
        func far(from other: RGB, by limit: Double) -> Bool {
            ((r - other.r) * (r - other.r) + (g - other.g) * (g - other.g) + (b - other.b) * (b - other.b)).squareRoot() > limit
        }
    }

    func at(_ x: Int, _ y: Int) -> RGB {
        let i = (y * width + x) * 4
        return RGB(r: Double(bytes[i]), g: Double(bytes[i + 1]), b: Double(bytes[i + 2]))
    }

    /// The first and last rows, within `rows`, holding a pixel of `columns` that passes `test`.
    func rows(in columns: ClosedRange<Int>, within rows: ClosedRange<Int>? = nil, _ test: (RGB) -> Bool) -> ClosedRange<Int>? {
        let ys = (rows ?? 0...(height - 1)).filter { y in columns.contains { test(at($0, y)) } }
        guard let first = ys.first, let last = ys.last else { return nil }
        return first...last
    }

    /// The first and last columns of `columns` holding a pixel of `rows` that passes `test`.
    func columns(in columns: ClosedRange<Int>, within rows: ClosedRange<Int>, _ test: (RGB) -> Bool) -> ClosedRange<Int>? {
        let xs = columns.filter { x in rows.contains { test(at(x, $0)) } }
        guard let first = xs.first, let last = xs.last else { return nil }
        return first...last
    }

    /// The runs of columns holding a pixel that passes `test`, runs under `join` pixels apart made one.
    func stretches(join: Int, _ test: (RGB) -> Bool) -> [ClosedRange<Int>] {
        var out: [ClosedRange<Int>] = []
        for x in 0..<width where (0..<height).contains(where: { test(at(x, $0)) }) {
            if let last = out.last, x - last.upperBound <= join { out[out.count - 1] = last.lowerBound...x } else { out.append(x...x) }
        }
        return out
    }
}
