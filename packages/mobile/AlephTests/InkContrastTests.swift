import Foundation
import Testing
@testable import Aleph

// The floors of the phone's inks (backlog #1807), computed from the numbers the
// screen draws: text that must be read takes the muted ink, 4.5:1 on every ground
// the phone paints, and a chip's name holds 4.5:1 on its ground. Each ink has an
// Increase Contrast step that holds a higher floor. The faint and ghost inks are
// decoration, so a test lists where they may stand.

private func channel(_ hex: UInt32, _ shift: UInt32) -> Double {
    let c = Double((hex >> shift) & 0xff) / 255
    return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
}

private func luminance(_ hex: UInt32) -> Double {
    0.2126 * channel(hex, 16) + 0.7152 * channel(hex, 8) + 0.0722 * channel(hex, 0)
}

/// WCAG 2's ratio of two sRGB colours.
private func contrast(_ a: UInt32, _ b: UInt32) -> Double {
    let (x, y) = (luminance(a), luminance(b))
    return (max(x, y) + 0.05) / (min(x, y) + 0.05)
}

/// A colour at `opacity` over a ground, in sRGB, as a view draws it.
private func over(_ top: UInt32, _ opacity: Double, _ ground: UInt32) -> UInt32 {
    func mix(_ shift: UInt32) -> UInt32 {
        let t = Double((top >> shift) & 0xff), g = Double((ground >> shift) & 0xff)
        return UInt32((t * opacity + g * (1 - opacity)).rounded())
    }
    return mix(16) << 16 | mix(8) << 8 | mix(0)
}

private enum Mode: CaseIterable {
    case light, dark, lightMore, darkMore

    var dark: Bool { self == .dark || self == .darkMore }
    var more: Bool { self == .lightMore || self == .darkMore }

    func of(_ ink: InkHex) -> UInt32 {
        switch self {
        case .light: ink.light
        case .dark: ink.dark
        case .lightMore: ink.lightMore
        case .darkMore: ink.darkMore
        }
    }

    /// The grounds the phone paints text on: the system's white or black, a pressed row's
    /// ground, inline code's wash of the ink, and a new result's wash of the accent.
    var grounds: [UInt32] {
        let page: UInt32 = dark ? 0x000000 : 0xffffff
        let ink = dark ? Ink.inkHex.dark : Ink.inkHex.light
        let accent: UInt32 = dark ? 0x8b94f5 : 0x3c4ac4
        return [page, dark ? 0x2b2c37 : 0xe7e8f2, over(ink, 0.07, page), over(accent, dark ? 0.16 : 0.09, page)]
    }
}

@Test func theInkAndTheMutedInkHoldTheTextFloorOnEveryGround() {
    for mode in Mode.allCases {
        for ground in mode.grounds {
            #expect(contrast(mode.of(Ink.inkHex), ground) >= (mode.more ? 12 : 11), "ink \(mode) on \(String(ground, radix: 16))")
            #expect(contrast(mode.of(Ink.mutedHex), ground) >= (mode.more ? 7 : 4.5), "muted \(mode) on \(String(ground, radix: 16))")
        }
    }
}

@Test func increaseContrastRaisesTheFaintAndGhostInksToTheirGraphicsFloors() {
    for mode in Mode.allCases where mode.more {
        for ground in mode.grounds {
            #expect(contrast(mode.of(Ink.faintHex), ground) >= 4.5, "faint \(mode) on \(String(ground, radix: 16))")
            #expect(contrast(mode.of(Ink.ghostHex), ground) >= 3, "ghost \(mode) on \(String(ground, radix: 16))")
        }
    }
    // Each step is a move toward more contrast: the faint and ghost inks never fall below it.
    for (name, ink) in [("ink", Ink.inkHex), ("muted", Ink.mutedHex), ("faint", Ink.faintHex), ("ghost", Ink.ghostHex)] {
        for dark in [false, true] {
            let page: UInt32 = dark ? 0x000000 : 0xffffff
            let (rest, more) = dark ? (ink.dark, ink.darkMore) : (ink.light, ink.lightMore)
            #expect(contrast(more, page) >= contrast(rest, page), "\(name) \(dark ? "dark" : "light")")
        }
    }
}

@Test func theLadderKeepsItsOrder() {
    for mode in Mode.allCases {
        let page = mode.grounds[0]
        let ratios = [Ink.inkHex, Ink.mutedHex, Ink.faintHex, Ink.ghostHex].map { contrast(mode.of($0), page) }
        #expect(ratios == ratios.sorted(by: >), "\(mode)")
    }
}

@Test func aChipsNameHoldsItsFloorOnItsGround() {
    for (name, row) in TagColors.table {
        let ink = TagColors.inks[name]!
        let (lightGround, darkGround) = (row.2, row.3)
        #expect(contrast(ink.0, lightGround) >= 4.5, "\(name) light: \(contrast(ink.0, lightGround))")
        #expect(contrast(ink.1, darkGround) >= 4.5, "\(name) dark: \(contrast(ink.1, darkGround))")
        #expect(contrast(ink.2, lightGround) >= 7, "\(name) light, more: \(contrast(ink.2, lightGround))")
        #expect(contrast(ink.3, darkGround) >= 7, "\(name) dark, more: \(contrast(ink.3, darkGround))")
    }
    #expect(Set(TagColors.inks.keys) == Set(TagColors.table.keys))
}

@Test func aTagWithNoColourAndOneOfYourOwnHoldTheFloorToo() {
    let accent = TagColors.accentInk
    let lightGround = over(0x3c4ac4, 0.10, 0xffffff), darkGround = over(0x8b94f5, 0.14, 0x000000)
    #expect(contrast(accent.light, lightGround) >= 4.5)
    #expect(contrast(accent.dark, darkGround) >= 4.5)
    #expect(contrast(accent.lightMore, lightGround) >= 7)
    #expect(contrast(accent.darkMore, darkGround) >= 7)

    // A colour of your own, whose wash is as light as its name can be set against, holds 6.5:1 under
    // Increase Contrast, not the palette's 7: every hue at the palette's strongest, the name at the lightness it takes
    // over the wash of the tint at the lightness the desktop's tint takes.
    let l = TagColors.ownInkL
    for hue in stride(from: 0.0, to: 360, by: 5) {
        let tintLight = OKLCH(l: 0.5, c: 0.2, h: hue), tintDark = OKLCH(l: 0.74, c: 0.2, h: hue)
        let groundLight = OKLCH.washed(tintLight, 0.10, on: TagColors.surfaceLight).hex
        let groundDark = OKLCH.washed(tintDark, 0.14, on: TagColors.surfaceDark).hex
        #expect(contrast(OKLCH(l: l.light, c: 0.2, h: hue).hex, groundLight) >= 4.5, "own hue \(hue) light")
        #expect(contrast(OKLCH(l: l.dark, c: 0.2, h: hue).hex, groundDark) >= 4.5, "own hue \(hue) dark")
        #expect(contrast(OKLCH(l: l.lightMore, c: 0.2, h: hue).hex, groundLight) >= 6.5, "own hue \(hue) light, more")
        #expect(contrast(OKLCH(l: l.darkMore, c: 0.2, h: hue).hex, groundDark) >= 6.5, "own hue \(hue) dark, more")
    }
}

/// The faint and ghost inks colour marks that carry no words. Every place the code uses
/// either is listed here with its count; a new one fails until it is read and listed, and a
/// text that must be read takes `Ink.muted`.
@Test func theFaintAndGhostInksStayForDecoration() throws {
    let folder = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Aleph")
    let decoration: [String: Int] = [
        "Bullet.swift": 6,           // the bullet's disc, ring, number mark and check's edge
        "FormulaRest.swift": 1,      // the = a screen reader skips
        "NodePage.swift": 1,         // the dot between a node's other names
        "RelationSections.swift": 1, // a group's chevron
        "RowText.swift": 2,          // a strike's line, on a done task and a trashed link
        "SearchCover.swift": 1,      // the clock before a recent search
        "Theme.swift": 2,            // the definitions
    ]
    var found: [String: Int] = [:]
    for file in try FileManager.default.contentsOfDirectory(atPath: folder.path()) where file.hasSuffix(".swift") {
        let text = try String(contentsOf: folder.appending(path: file), encoding: .utf8)
        let count = text.components(separatedBy: "\n").filter { $0.contains("Ink.faint") || $0.contains("Ink.ghost") || $0.contains("static let faint =") || $0.contains("static let ghost =") }.count
        if count > 0 { found[file] = count }
    }
    #expect(found == decoration)
}
