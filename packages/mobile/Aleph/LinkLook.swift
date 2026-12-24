import Foundation

// How a link to a node looks, from what its target is: the desktop's rules
// (`link-tints.ts`, `.inline-link` in `outliner.css`). A link to a tagged node
// takes its tags' colour, the blend of several, in its ink and its line; a tag
// block's own links take the tag's colour. The neutral colour and a tag with no
// colour lend none, so a link to a node tagged only with them keeps the accent.
// A link to a node the snapshot no longer holds, one in the Trash, is struck
// through, faint and inert.

nonisolated enum LinkLook {
    enum Look: Equatable {
        /// No tint: the accent.
        case accent
        /// The target's tags' tint, in each theme.
        case tinted(OKLCH, OKLCH)
        /// The target is gone: struck through, faint, opening nothing.
        case trashed

        static func tinted(_ tint: (light: OKLCH, dark: OKLCH)) -> Look { .tinted(tint.light, tint.dark) }
    }

    /// How a link to `id` looks. `tagOf` names the tag each tag block stands for (`Derived.tagOf`).
    static func look(of id: String, in snapshot: GraphSnapshot?, tagOf: [String: String]) -> Look {
        guard let snapshot else { return .accent }
        guard let node = snapshot.nodes[id] else { return .trashed }
        let names = tagOf[id].map { [$0] } ?? node.tags ?? []
        let tints = names.compactMap { name -> (light: OKLCH, dark: OKLCH)? in
            guard let color = snapshot.tags[name]?.color, color != neutral else { return nil }
            return TagColors.tint(color)
        }
        return tints.isEmpty ? .accent : .tinted(TagColors.blend(tints))
    }

    /// The colour that lends a link none (design-system D52).
    private static let neutral = "neutral"
}
