import SwiftUI
import UIKit

// The face a row's text is set in, with what goes with it: the font, the
// middle a tag chip centres on, and the face its modifier keys come from.
//
// Geist and the titles' serif have no ⌃ ⌘ ⌥. The Mac's text face lists the
// system's face right after Geist (`--font-ui` in
// `packages/desktop/src/styles/tokens.css`), so on a Mac those keys come from
// SF, as tall as a capital. iOS fills them from a fallback of its own that
// draws ⌥ at about two thirds of a capital, so the phone sets them in the
// system's face at the text's size and weight, as the Mac does (backlog
// #1827). Code keeps the keys' face of its own (`Face.keyed`, #1821).

nonisolated struct RowFace: Sendable {
    enum Family: Sendable { case text, title }

    let family: Family
    let style: Font.TextStyle
    var weight: Font.Weight = .regular

    static let body = RowFace(family: .text, style: .body)

    /// The face's font, scaled with the text size the person sets.
    var font: Font {
        switch family {
        case .text: Face.text(style, weight: weight)
        case .title: Face.title(style)
        }
    }

    /// The face a tag chip beside the text centres on (`TagChipGrounds`).
    var reference: ChipReference { family == .title ? .title : .geist }

    /// The system's face at this face's size and weight, at `typeSize`: for the modifier keys.
    func keys(at typeSize: DynamicTypeSize) -> Font {
        let ui = Face.uiStyle(style)
        let size = UIFont.preferredFont(forTextStyle: ui, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(typeSize))).pointSize
        // The titles' serif is a step larger than its style and set at 600 (`Face.title`).
        return family == .title ? .system(size: size * 29 / 26, weight: .semibold) : .system(size: size, weight: weight)
    }

    /// `text` with each modifier key that has no font of its own set in `keys`;
    /// a run that has one, as code, keeps it.
    static func keyed(_ text: AttributedString, _ keys: Font) -> AttributedString {
        var out = text
        var i = out.characters.startIndex
        while i < out.characters.endIndex {
            let next = out.characters.index(after: i)
            if Face.keyCharacters.contains(out.characters[i]), out[i..<next].font == nil { out[i..<next].font = keys }
            i = next
        }
        return out
    }

    /// A note's text with its modifier keys in the system's face at the note's size.
    func note(_ text: AttributedString, at typeSize: DynamicTypeSize) -> Text {
        Text(Self.keyed(text, keys(at: typeSize))).font(font)
    }
}
