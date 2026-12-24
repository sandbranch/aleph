import SwiftUI

// Inline code's ground, drawn as the Mac's `code.inline-code`
// (`packages/desktop/src/styles/outliner.css`): as tall as the code face's
// own line, its ascent and descent with no leading, with the Mac's round
// corners and its room on each side, which there comes from the two hidden
// backticks narrowed to 0.22 em (`--tracking-code-mark`). An attributed
// string's background fills the whole line and has neither corners nor
// room, so the ground is drawn under the code by `TagChipGrounds`, as a
// tag chip's is (backlog #1823).

/// Which code span a stretch of text belongs to: the index keeps two spans
/// side by side apart.
nonisolated struct CodeSpan: TextAttribute, Sendable, Hashable {
    let index: Int
}

/// The code span's mark in an attributed string, which `RowText.chipText`
/// turns into `CodeSpan` on the text it makes.
nonisolated enum CodeSpanKey: AttributedStringKey {
    typealias Value = CodeSpan
    static let name = "AlephCodeSpan"
}

nonisolated enum CodeGround {
    /// Geist Mono's line in ems, ascent 1005 and descent 295
    /// (`Fonts/GeistMono-Variable.ttf`): the Mac's ground with
    /// `line-height: none` is the content area, which is this line.
    static let ascent: CGFloat = 1.005
    static let line: CGFloat = 1.3
    /// The corner, the Mac's `--radius-xs`, 7 px on its 13.8 px code (0.92 of
    /// its 15 px body), in ems of the code.
    static let radius: CGFloat = 7 / 13.8
    /// The room on each side, in ems of the code: a backtick's 0.6 em less
    /// the Mac's 0.38 em of tracking.
    static let room: CGFloat = 0.22

    /// The room's text: a blank glyph half an em wide in the tag icon's font
    /// (`RowText.chipPad`), set at twice the room so it is the room wide.
    /// It is no space, so a line never breaks between it and the code, and
    /// it is drawn only: the row's text, what a search marks in it and what
    /// VoiceOver says keep the code as it is.
    static func pad(_ style: Font.TextStyle) -> Text {
        Text(verbatim: RowText.chipPad).font(Face.tagIcon(style, scale: 2 * room))
    }

    /// A span's ground on a line: across its runs, from the code face's
    /// ascent above `baseline` to its descent below, at the code's `size`.
    static func ground(across runs: CGRect, size: CGFloat, baseline: CGFloat) -> CGRect {
        CGRect(x: runs.minX, y: baseline - ascent * size, width: runs.width, height: line * size)
    }
}
