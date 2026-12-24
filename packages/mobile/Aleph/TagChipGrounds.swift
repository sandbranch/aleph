import SwiftUI

// A tag chip's ground, drawn as the desktop's chip (`.block-tag--readonly`
// in primitives.css): a rounded rectangle round the icon and the name, with
// their padding. The chip stays text, so it wraps with the row, grows with
// Dynamic Type, and VoiceOver reads it; the ground is drawn under it by
// `TagChipGrounds`, since an attributed string's background can have
// neither padding nor round corners (backlog #1777).

/// Which chip a stretch of text belongs to, and its ground's colour: the
/// index keeps two chips of one colour side by side apart.
nonisolated struct TagChip: TextAttribute, Sendable {
    let index: Int
    let ground: Color
}

/// The chip's mark in an attributed string, which `RowText.chipText` turns
/// into `TagChip` on the text it makes.
nonisolated enum TagChipKey: AttributedStringKey {
    typealias Value = TagChip
    static let name = "AlephTagChip"
}

/// The face a line's text is set in, as far as a chip beside it needs: its
/// line (ascent plus descent) and the middle of its capitals and digits
/// above the baseline, both in ems (backlog #1786). The ground centres on
/// that middle, so it sits on the text's ink whatever the face.
nonisolated struct ChipReference: Sendable {
    let line: CGFloat
    let middle: CGFloat

    /// Geist: line 1005 + 295, capitals and digits 710 tall, middle 355 (`Fonts/Geist-Variable.ttf`).
    static let geist = ChipReference(line: 1.3, middle: 0.355)
    /// The titles' Source Serif 4 (`Fonts/AlephTitle-SemiBold.ttf`): line 1036 + 335.
    /// Its capitals are 664 tall (middle 332), its flat-topped digits 648 and
    /// its round ones 654 with a 14 overshoot below (middle 324 to 334), so
    /// the middle of the two sits at 328, within 0.2 pt of both at 24.5 pt.
    /// The line's own middle, half of ascent less descent (350.5), is 22 above that.
    static let title = ChipReference(line: 1.371, middle: 0.328)
}

/// Draws each inline code span's ground and each chip's ground on its line
/// (`CodeGround`), then the text: the chip's text
/// raised so its middle sits on the middle of the line's capitals and
/// digits, and the ground centred on it.
nonisolated struct TagChipGrounds: TextRenderer {
    /// The face of the text the chips stand beside.
    var reference: ChipReference = .geist

    /// The desktop's chip at its 12 px caption: 19 px tall, its corners 7 px.
    static let height: CGFloat = 19 / 12
    static let radius: CGFloat = 7 / 12
    /// Geist's line, ascent and descent, in ems (`Fonts/Geist-Variable.ttf`):
    /// a chip's runs give their size by it, and the tag icon's font has the same line.
    static let geistLine: CGFloat = 1.3
    /// The chip's middle above its baseline, in ems: between the middle of
    /// a lowercase name's ink (half Geist's x-height, 0.265, where the tag
    /// icon centres too) and the middle of a name in digits or capitals
    /// (0.36, where the desktop centres the name, its icon a pixel low).
    /// Measured from the simulator's pixels, the chip's text at 14 pt, the
    /// icon, a lowercase name and a name in digits each sit within 0.75 pt of
    /// the ground's middle.
    static let middle: CGFloat = 0.30

    /// Room past the text's frame: a chip on a line of its own is taller than its line.
    var displayPadding: EdgeInsets { EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0) }

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        for line in layout {
            let bounds = line.typographicBounds
            // Inline code's grounds first, under the code (backlog #1823).
            for (code, rect) in Self.spans(line.map { ($0[CodeSpan.self], $0.typographicBounds.rect) }) {
                // The code's size from its own runs; the room on its sides is set smaller.
                let size = line.filter { $0[CodeSpan.self] == code }.map { ($0.typographicBounds.ascent + $0.typographicBounds.descent) / CodeGround.line }.max() ?? 0
                let ground = CodeGround.ground(across: rect, size: size, baseline: bounds.origin.y)
                ctx.fill(Path(roundedRect: ground, cornerRadius: CodeGround.radius * size, style: .continuous), with: .color(Ink.codeGround))
            }
            let runs = line.map { (chip: $0[TagChip.self], bounds: $0.typographicBounds) }
            // The middle of the capitals and digits of the line's own text,
            // sized by its tallest run; a line of chips alone, Geist's.
            let text = runs.filter { $0.chip == nil }
            let face = text.isEmpty ? ChipReference.geist : reference
            let size = (text.isEmpty ? runs : text).map { ($0.bounds.ascent + $0.bounds.descent) / face.line }.max() ?? 0
            let middle = bounds.origin.y - face.middle * size
            var lift: [Int: CGFloat] = [:]
            for g in Self.grounds(runs.map { ($0.chip, $0.bounds.rect) }) {
                let size = runs.filter { $0.chip == g.chip }.map { ($0.bounds.ascent + $0.bounds.descent) / Self.geistLine }.max() ?? 0
                let rect = Self.ground(across: g.rect, size: size, middle: middle)
                ctx.fill(Path(roundedRect: rect, cornerRadius: Self.radius * size, style: .continuous), with: .color(g.chip.ground))
                lift[g.chip.index] = middle - (bounds.origin.y - Self.middle * size)
            }
            for run in line {
                if let chip = run[TagChip.self], let dy = lift[chip.index] {
                    var raised = ctx
                    raised.translateBy(x: 0, y: dy)
                    raised.draw(run)
                } else {
                    ctx.draw(run)
                }
            }
        }
    }

    /// One line's chips: the runs each chip marks, joined into one
    /// rectangle, in the order of their first run.
    static func grounds(_ runs: [(TagChip?, CGRect)]) -> [(chip: TagChip, rect: CGRect)] {
        spans(runs).map { (chip: $0.0, rect: $0.1) }
    }

    /// One line's stretches of a kind, a chip or a code span: the runs each
    /// marks, joined into one rectangle, in the order of their first run.
    static func spans<Mark: Equatable>(_ runs: [(Mark?, CGRect)]) -> [(Mark, CGRect)] {
        var out: [(Mark, CGRect)] = []
        for case let (mark?, rect) in runs {
            if let i = out.firstIndex(where: { $0.0 == mark }) {
                out[i].1 = out[i].1.union(rect)
            } else {
                out.append((mark, rect))
            }
        }
        return out
    }

    /// A chip's ground: across its runs, the desktop's height at the chip's
    /// text size, centred on `middle`.
    static func ground(across runs: CGRect, size: CGFloat, middle: CGFloat) -> CGRect {
        let height = Self.height * size
        return CGRect(x: runs.minX, y: middle - height / 2, width: runs.width, height: height)
    }
}

nonisolated extension RowText {
    /// Text from an attributed string whose chips carry `TagChipKey` and
    /// whose inline code carries `CodeSpanKey`: each chip's text marked with
    /// its `TagChip`, and each code span's with its `CodeSpan` between the
    /// room on its two sides (`CodeGround.pad`), for `TagChipGrounds` to draw.
    static func chipText(_ a: AttributedString) -> Text {
        let runs = Array(a.runs[TagChipKey.self, CodeSpanKey.self])
        guard runs.contains(where: { $0.0 != nil || $0.1 != nil }) else { return Text(a) }
        var out = Text(verbatim: "")
        for (i, run) in runs.enumerated() {
            var part = AttributedString(a[run.2])
            part[TagChipKey.self] = nil
            part[CodeSpanKey.self] = nil
            var text = Text(part)
            if let chip = run.0 { text = text.customAttribute(chip) }
            if let code = run.1 {
                let pad = CodeGround.pad(.callout).customAttribute(code)
                let first = i == 0 || runs[i - 1].1 != code
                let last = i == runs.count - 1 || runs[i + 1].1 != code
                text = Text("\(first ? pad : Text(verbatim: ""))\(text.customAttribute(code))\(last ? pad : Text(verbatim: ""))")
            }
            out = Text("\(out)\(text)")
        }
        return out
    }

    /// Whether a row's text holds inline code, whose ground `TagChipGrounds` draws.
    static func holdsCode(_ node: SnapshotNode) -> Bool {
        node.runs?.contains { if case .code = $0.kind { true } else { false } } ?? false
    }
}
