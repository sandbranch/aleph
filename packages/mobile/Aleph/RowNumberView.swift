import SwiftUI

/// A row's number (backlog #145), between its bullet and its text, as the Mac's: the text's size, tabular
/// figures, the muted ink, on its first line's baseline, in a column as wide as the widest number of its list.
/// VoiceOver reads it in the row's label, before the text.
struct RowNumberView: View {
    let number: RowNumber
    var face: RowFace = .body
    /// Beside a code block, whose text is smaller and stands inside its box: centred on its capitals.
    var besideCode = false

    @Environment(\.dynamicTypeSize) private var typeSize

    private var top: CGFloat {
        // The box's own padding over its text, then the two faces' capitals.
        besideCode ? 6 + Face.capMiddle(code: true, .callout, at: typeSize) - Face.capMiddle(code: false, .body, at: typeSize) : 0
    }

    var body: some View {
        Text(String(repeating: "0", count: number.width))
            .hidden()
            .overlay(alignment: .topLeading) { Text(number.text).fixedSize() }
            .font(face.font)
            .monospacedDigit()
            .foregroundStyle(Ink.muted)
            .lineLimit(1)
            .fixedSize()
            .padding(.top, top)
            .accessibilityHidden(true)
    }
}
