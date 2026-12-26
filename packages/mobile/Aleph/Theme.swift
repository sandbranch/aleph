import SwiftUI
import UIKit
import CoreText

// The desktop's colours, light and dark, in its default theme
// (`packages/desktop/src/styles/tokens.css`), as hex from its oklch tokens.

extension Color {
    /// A colour that follows the theme, and the system's Increase Contrast
    /// (Settings › Accessibility › Display & Text Size): `lightMore` and
    /// `darkMore` replace the two while it is on, and stay the same colour when
    /// they are not given.
    nonisolated init(light: UInt32, dark: UInt32, lightOpacity: Double = 1, darkOpacity: Double = 1, lightMore: UInt32? = nil, darkMore: UInt32? = nil) {
        func ui(_ hex: UInt32, _ alpha: Double) -> UIColor {
            UIColor(
                red: CGFloat((hex >> 16) & 0xff) / 255,
                green: CGFloat((hex >> 8) & 0xff) / 255,
                blue: CGFloat(hex & 0xff) / 255,
                alpha: alpha
            )
        }
        let l = ui(light, lightOpacity)
        let d = ui(dark, darkOpacity)
        let lm = ui(lightMore ?? light, lightOpacity)
        let dm = ui(darkMore ?? dark, darkOpacity)
        self.init(uiColor: UIColor {
            let more = $0.accessibilityContrast == .high
            return $0.userInterfaceStyle == .dark ? (more ? dm : d) : (more ? lm : l)
        })
    }
}

/// An ink's four sRGB values, `0xrrggbb`: light and dark, and each as Increase
/// Contrast draws it. The table the tests read, so the floors are held on the
/// numbers the screen shows.
nonisolated struct InkHex: Sendable {
    let light: UInt32
    let dark: UInt32
    let lightMore: UInt32
    let darkMore: UInt32

    var color: Color { Color(light: light, dark: dark, lightMore: lightMore, darkMore: darkMore) }
}

nonisolated enum Ink {
    // The four inks of the desktop's ladder (`tokens.css`). `ink` and `muted` are text: `muted`
    // holds 4.5:1 on every ground the phone draws, 5.4 at the least, and is the ink of any text
    // that must be read. `faint` and `ghost` are decoration, in the glyphs, the strokes and the
    // lines that carry no words, under 4.5:1 by design (backlog #1807). Increase Contrast moves
    // each: the ink to 12:1, the muted ink to 7:1, the faint ink to 4.5:1, the ghost ink to 3:1.
    static let inkHex = InkHex(light: 0x15161e, dark: 0xe8e9f2, lightMore: 0x0b0c12, darkMore: 0xeeeff8)
    static let mutedHex = InkHex(light: 0x56576a, dark: 0x9ea0b4, lightMore: 0x494a5d, darkMore: 0xb6b8cc)
    static let faintHex = InkHex(light: 0x8b8da2, dark: 0x6b6d80, lightMore: 0x65677b, darkMore: 0x9093a7)
    static let ghostHex = InkHex(light: 0xb4b6c6, dark: 0x4f5061, lightMore: 0x828392, darkMore: 0x747587)
    static let ink = inkHex.color
    static let muted = mutedHex.color
    static let faint = faintHex.color
    static let ghost = ghostHex.color
    static let surfaceActive = Color(light: 0xe7e8f2, dark: 0x2b2c37)
    /// A hairline between two parts of a list: the desktop's `--rule`.
    static let rule = Color(light: 0xe4e5ee, dark: 0x2a2b35)
    static let ruleStrong = Color(light: 0xd2d3e0, dark: 0x3a3b48)
    static let accent = Color(light: 0x3c4ac4, dark: 0x8b94f5)
    /// An error's token: the desktop's `--danger`.
    static let danger = Color(light: 0xb4283c, dark: 0xf2788a)
    /// A constraint not met, "Required" on an empty field: the desktop's `--warn`.
    static let warn = Color(light: 0x8a5a00, dark: 0xe0b268)
    static let accentHover = Color(light: 0x303ca6, dark: 0xa0aaf8)
    static let accentEdge = Color(light: 0xbfcbf3, dark: 0x454a8f)
    /// Inline code's and a code block's ground: the ink at 7 %.
    static let codeGround = Color(light: 0x15161e, dark: 0xe8e9f2, lightOpacity: 0.07, darkOpacity: 0.07)
    static let highlight = Color(light: 0xfce765, dark: 0xdcbc33, lightOpacity: 0.8, darkOpacity: 0.32)
    /// What a search found, as the desktop's `--mark`: the accent at 20 % light, 28 % dark.
    /// A search's result new since the last look: the desktop's accent wash (docs/plans/new-since-you-looked.md).
    static let newWash = Color(light: 0x3c4ac4, dark: 0x8b94f5, lightOpacity: 0.09, darkOpacity: 0.16)
    static let mark = Color(light: 0x3c4ac4, dark: 0x8b94f5, lightOpacity: 0.2, darkOpacity: 0.28)
}

/// A tag colour's three uses: a chip's text and ground, and a tagged row's bullet.
nonisolated struct TagPaint: Sendable {
    let text: Color
    let ground: Color
    let bullet: Color
}

nonisolated enum TagColors {
    /// By the colour's name (`TAG_COLOR_NAMES`): text, ground and bullet, each light then dark.
    static let table: [String: (UInt32, UInt32, UInt32, UInt32, UInt32, UInt32)] = [
        "neutral": (0x525369, 0x9496ae, 0xececef, 0x2a2b34, 0xb3b5ce, 0x4e4f65),
        "purple": (0x6929c4, 0x8a3ffc, 0xeeebfb, 0x28243e, 0xc493ff, 0x6500cb),
        "cyan": (0x1192e8, 0x33b1ff, 0xebf5fe, 0x222e3d, 0x51bfff, 0x00569d),
        "teal": (0x005d5d, 0x007d79, 0xe7eeee, 0x1e282e, 0x7cc7c6, 0x00615d),
        "magenta": (0x9f1853, 0xff7eb6, 0xf8e9ec, 0x372935, 0xff83b0, 0x901257),
        "red": (0xfa4d56, 0xfa4d56, 0xffefee, 0x37252b, 0xff7578, 0xa70010),
        "maroon": (0x570408, 0xb05551, 0xefe5e4, 0x2e242a, 0xf79a91, 0x87302f),
        "green": (0x198038, 0x6fdc8c, 0xe9f2ea, 0x273331, 0x72d083, 0x00671c),
        "blue": (0x002d9c, 0x4589ff, 0xe4eaf7, 0x222a3e, 0x77b3ff, 0x0046b6),
        "pink": (0xee538b, 0xd12771, 0xffeff3, 0x33222d, 0xff79ae, 0xa0004b),
        "yellow": (0xb28600, 0xd2a106, 0xf7f3ea, 0x312d28, 0xdeb046, 0x754700),
        "aqua": (0x009d9a, 0x08bdba, 0xebf5f5, 0x223035, 0x53cdc9, 0x006564),
    ]

    /// The name on a chip, light then dark, then as Increase Contrast draws them: the
    /// swatch's hue at the lightness that holds 4.5:1 on the chip's ground and on every ground
    /// the desktop's wash sits on, 7:1 under Increase Contrast (backlog #1807). The swatch
    /// above stays for the bullet, the halo and a link's line, which are not text.
    static let inks: [String: (UInt32, UInt32, UInt32, UInt32)] = [
        "neutral": (0x525369, 0xa1a3bb, 0x3b3c51, 0xc9cbe4),
        "purple": (0x6929c4, 0xc182ff, 0x5500aa, 0xecb0ff),
        "cyan": (0x005eb0, 0x33b1ff, 0x003e8e, 0x68deff),
        "teal": (0x005d5d, 0x4bada8, 0x004546, 0x74d5cf),
        "magenta": (0x9f1853, 0xff7eb6, 0x7e0039, 0xffbaf2),
        "red": (0xbe0026, 0xff797c, 0x8a0000, 0xffb9b7),
        "maroon": (0x570408, 0xe4847e, 0x570408, 0xffb2ab),
        "green": (0x006b24, 0x6fdc8c, 0x004b00, 0x7eeb9a),
        "blue": (0x002d9c, 0x5fa5ff, 0x002d9c, 0x8ad3ff),
        "pink": (0xb5135d, 0xff6aa7, 0x870039, 0xffabe5),
        "yellow": (0x805500, 0xd2a106, 0x613800, 0xfbc94b),
        "aqua": (0x006967, 0x08bdba, 0x004a49, 0x51e4e0),
    ]

    /// A colour of your own draws its name at these lightnesses, its hue and chroma kept.
    static let ownInkL = (light: 0.39, dark: 0.81, lightMore: 0.30, darkMore: 0.96)

    /// A tag with no colour takes the accent, a step lighter in the dark theme for its name.
    static let accentInk = InkHex(light: 0x3c4ac4, dark: 0x9da7ff, lightMore: 0x2b31ab, darkMore: 0xbbc7ff)
    private static let accent = TagPaint(
        text: accentInk.color,
        ground: Color(light: 0x3c4ac4, dark: 0x8b94f5, lightOpacity: 0.1, darkOpacity: 0.14),
        bullet: Color(light: 0x3c4ac4, dark: 0x8b94f5, lightOpacity: 0.45, darkOpacity: 0.55)
    )

    private static let paints: [String: TagPaint] = table.reduce(into: [:]) { out, entry in
        let t = entry.value
        let i = inks[entry.key] ?? (t.0, t.1, t.0, t.1)
        out[entry.key] = TagPaint(
            text: Color(light: i.0, dark: i.1, lightMore: i.2, darkMore: i.3),
            ground: Color(light: t.2, dark: t.3),
            bullet: Color(light: t.4, dark: t.5)
        )
    }

    /// A tag's paint by its colour: one of the twelve, one of your own
    /// (`#3a7bd5`), or none, the accent.
    static func paint(_ value: String?) -> TagPaint {
        guard let value else { return accent }
        if let named = paints[value] { return named }
        if let own = ownTint(value) { return paint(of: own) }
        return accent
    }

    /// A tagged row's bullet, as the desktop's tinted bullet takes it
    /// (`blendTagTints`, `outliner.css`): the tints of its tags that have a
    /// colour, mixed in oklch an equal share each, the hue the shorter way
    /// round, so a yellow and a blue make a green (your answer of
    /// 2026-11-13), at the ghost ink's lightness. One tag keeps its own
    /// bullet; none with a colour, the accent's.
    static func bullet(_ values: [String?]) -> Color {
        let tints = values.compactMap { $0.flatMap(tint) }
        guard tints.count > 1 else { return paint(values.first { $0.flatMap(tint) != nil } ?? nil).bullet }
        let mixed = blend(tints)
        return Color(light: bulletOf(mixed.light, ghost: ghostLight).hex, dark: bulletOf(mixed.dark, ghost: ghostDark).hex)
    }

    /// The mix of several tints, an equal share each (`blendTagTints`): nested oklch mixes,
    /// the k-th taking 1/k. One tint comes back as it is. `tints` is not empty.
    static func blend(_ tints: [(light: OKLCH, dark: OKLCH)]) -> (light: OKLCH, dark: OKLCH) {
        var light = tints[0].light
        var dark = tints[0].dark
        for k in stride(from: 2, through: tints.count, by: 1) {
            let share = Double(k - 1) / Double(k)
            light = OKLCH.mix(light, share, tints[k - 1].light)
            dark = OKLCH.mix(dark, share, tints[k - 1].dark)
        }
        return (light, dark)
    }

    /// A link's ink and line for a tint, as the desktop derives them (`.inline-link` in
    /// `outliner.css`): the ink is the tint over the row's ink, 22 % ink in the light theme and
    /// 26 % in the dark (`--tint-press`), and the line the tint at 32 % and 42 % (`--tint-soft`)
    /// over the surface, both mixed in oklab.
    static func link(_ tint: (light: OKLCH, dark: OKLCH)) -> (ink: Color, edge: Color) {
        (
            Color(light: OKLCH.washed(tint.light, 0.78, on: OKLCH(hex: 0x15161e)).hex, dark: OKLCH.washed(tint.dark, 0.74, on: OKLCH(hex: 0xe8e9f2)).hex),
            Color(light: OKLCH.washed(tint.light, 0.32, on: surfaceLight).hex, dark: OKLCH.washed(tint.dark, 0.42, on: surfaceDark).hex)
        )
    }

    /// One stop of the halo's ring: where it stands round the circle, 0 at 12
    /// o'clock to 1 back at it, and its colour in each theme, `0xrrggbb`.
    struct HaloStop: Equatable {
        let location: Double
        let light: UInt32
        let dark: UInt32
    }

    /// The stops drawn between two tags' colours, so the ring reads as smooth
    /// as the desktop's: `AngularGradient` blends in sRGB, and the desktop
    /// blends `in oklab`, so each stretch is cut into this many and every
    /// cut is mixed in OKLab here.
    private static let haloSteps = 12

    /// A closed row's halo as the desktop draws it (`haloGradient`,
    /// backlog 01a1fe5d-4): with two tags or more that have a colour, a ring
    /// through their bullet colours, in the order the tags stand on the row,
    /// evenly spaced from 12 o'clock, the first colour again at the end so it
    /// closes with no seam, each stretch mixed in OKLab. Nil for fewer than
    /// two: the halo is then the bullet's own colour.
    static func haloRing(_ values: [String?]) -> [HaloStop]? {
        let tints = values.compactMap { $0.flatMap(tint) }
        guard tints.count > 1 else { return nil }
        let light = tints.map { bulletOf($0.light, ghost: ghostLight) }
        let dark = tints.map { bulletOf($0.dark, ghost: ghostDark) }
        var stops: [HaloStop] = []
        for i in 0..<tints.count {
            let next = (i + 1) % tints.count
            for j in 0..<haloSteps {
                let t = Double(j) / Double(haloSteps)
                stops.append(HaloStop(
                    location: (Double(i) + t) / Double(tints.count),
                    light: OKLCH.mixedInLab(light[i], t, light[next]).hex,
                    dark: OKLCH.mixedInLab(dark[i], t, dark[next]).hex
                ))
            }
        }
        stops.append(HaloStop(location: 1, light: light[0].hex, dark: dark[0].hex))
        return stops
    }

    /// The ring as SwiftUI takes it.
    static func halo(_ values: [String?]) -> [Gradient.Stop]? {
        haloRing(values)?.map { Gradient.Stop(color: Color(light: $0.light, dark: $0.dark), location: $0.location) }
    }

    /// A tag's tint in each theme, the colour its chip's name takes: one of
    /// the twelve's, or one of your own's. Nil for no colour.
    static func tint(_ value: String) -> (light: OKLCH, dark: OKLCH)? {
        if let t = table[value] { return (OKLCH(hex: t.0), OKLCH(hex: t.1)) }
        return ownTint(value)
    }

    /// A colour of your own (`#` and six hex digits): its hue and strength
    /// at the lightness the tint takes on each theme's ground, its strength
    /// no more than the palette's top (the desktop's `tagTintVar`).
    private static func ownTint(_ value: String) -> (light: OKLCH, dark: OKLCH)? {
        guard value.count == 7, value.first == "#", let hex = UInt32(value.dropFirst(), radix: 16) else { return nil }
        let picked = OKLCH(hex: hex)
        let c = min(picked.c, 0.2)
        return (OKLCH(l: 0.5, c: c, h: picked.h), OKLCH(l: 0.74, c: c, h: picked.h))
    }

    /// A tint's three uses: the name in it, the chip's ground its wash on
    /// the surface (10 % light, 14 % dark, mixed in oklab), the bullet at the
    /// ghost ink's lightness.
    private static func paint(of tint: (light: OKLCH, dark: OKLCH)) -> TagPaint {
        TagPaint(
            text: Color(
                light: OKLCH(l: ownInkL.light, c: tint.light.c, h: tint.light.h).hex, dark: OKLCH(l: ownInkL.dark, c: tint.dark.c, h: tint.dark.h).hex,
                lightMore: OKLCH(l: ownInkL.lightMore, c: tint.light.c, h: tint.light.h).hex, darkMore: OKLCH(l: ownInkL.darkMore, c: tint.dark.c, h: tint.dark.h).hex
            ),
            ground: Color(light: OKLCH.washed(tint.light, 0.10, on: surfaceLight).hex, dark: OKLCH.washed(tint.dark, 0.14, on: surfaceDark).hex),
            bullet: Color(light: bulletOf(tint.light, ghost: ghostLight).hex, dark: bulletOf(tint.dark, ghost: ghostDark).hex)
        )
    }

    private static func bulletOf(_ tint: OKLCH, ghost: Double) -> OKLCH {
        OKLCH(l: ghost, c: tint.c, h: tint.h)
    }

    // The desktop's default surface and ghost ink lightness (`tokens.css`).
    static let surfaceLight = OKLCH(l: 1, c: 0, h: 282)
    static let surfaceDark = OKLCH(l: 0.2285, c: 0.0136, h: 282)
    private static let ghostLight = 0.7797
    private static let ghostDark = 0.436
}

/// A colour in Oklab's polar form, as the desktop's tokens are written:
/// lightness 0 to 1, chroma, hue in degrees.
nonisolated struct OKLCH: Sendable, Equatable {
    var l: Double
    var c: Double
    var h: Double

    init(l: Double, c: Double, h: Double) {
        self.l = l
        self.c = c
        self.h = h
    }

    /// From an sRGB colour, `0xrrggbb`.
    init(hex: UInt32) {
        func linear(_ v: UInt32) -> Double {
            let c = Double(v) / 255
            return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        let lab = OKLCH.lab(linear(hex >> 16 & 0xff), linear(hex >> 8 & 0xff), linear(hex & 0xff))
        let c = (lab.a * lab.a + lab.b * lab.b).squareRoot()
        let h = atan2(lab.b, lab.a) * 180 / .pi
        self.init(l: lab.l, c: c, h: h < 0 ? h + 360 : h)
    }

    /// As sRGB, `0xrrggbb`, each channel held inside the gamut.
    var hex: UInt32 {
        let rad = h * .pi / 180
        return OKLCH.hex(l: l, a: c * cos(rad), b: c * sin(rad))
    }

    /// CSS's `color-mix(in oklch, a share, b)`: lightness and chroma by
    /// share, the hue the shorter way round.
    static func mix(_ a: OKLCH, _ share: Double, _ b: OKLCH) -> OKLCH {
        var d = b.h - a.h
        if d > 180 { d -= 360 } else if d < -180 { d += 360 }
        var h = a.h + d * (1 - share)
        if h < 0 { h += 360 } else if h >= 360 { h -= 360 }
        return OKLCH(l: a.l * share + b.l * (1 - share), c: a.c * share + b.c * (1 - share), h: h)
    }

    /// CSS's `color-mix(in oklab, a, b)` at `t` of the way from `a` to `b`:
    /// lightness and both colour axes by share, with no turn of the hue, so
    /// two far-apart hues pass through a muted colour as the gradient's do.
    static func mixedInLab(_ a: OKLCH, _ t: Double, _ b: OKLCH) -> OKLCH {
        let (ar, br) = (a.rad, b.rad)
        let l = a.l + (b.l - a.l) * t
        let x = a.c * cos(ar) + (b.c * cos(br) - a.c * cos(ar)) * t
        let y = a.c * sin(ar) + (b.c * sin(br) - a.c * sin(ar)) * t
        let h = atan2(y, x) * 180 / .pi
        return OKLCH(l: l, c: (x * x + y * y).squareRoot(), h: h < 0 ? h + 360 : h)
    }

    /// CSS's `color-mix(in oklab, tint share, ground)`: a wash of the tint on the ground.
    static func washed(_ tint: OKLCH, _ share: Double, on ground: OKLCH) -> OKLCH {
        let t = tint.rad
        let g = ground.rad
        let l = tint.l * share + ground.l * (1 - share)
        let a = tint.c * cos(t) * share + ground.c * cos(g) * (1 - share)
        let b = tint.c * sin(t) * share + ground.c * sin(g) * (1 - share)
        let h = atan2(b, a) * 180 / .pi
        return OKLCH(l: l, c: (a * a + b * b).squareRoot(), h: h < 0 ? h + 360 : h)
    }

    private var rad: Double { h * .pi / 180 }

    /// Linear sRGB to Oklab (Björn Ottosson's matrices, as the desktop's `appearance-color.ts`).
    private static func lab(_ r: Double, _ g: Double, _ b: Double) -> (l: Double, a: Double, b: Double) {
        let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
        let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
        let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
        return (
            0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
        )
    }

    private static func hex(l L: Double, a: Double, b: Double) -> UInt32 {
        let l = pow(L + 0.3963377774 * a + 0.2158037573 * b, 3)
        let m = pow(L - 0.1055613458 * a - 0.0638541728 * b, 3)
        let s = pow(L - 0.0894841775 * a - 1.2914855480 * b, 3)
        let rgb = [
            4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
        ]
        return rgb.reduce(UInt32(0)) { out, v in
            let c = min(1, max(0, v))
            let e = c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1 / 2.4) - 0.055
            return out << 8 | UInt32((e * 255).rounded())
        }
    }
}

/// The desktop's faces (2026-11-14): Geist for the text, Geist Mono for code,
/// and since 2026-11-23 Source Serif 4 for a page's title (`title`, OFL 1.1,
/// `SourceSerif4-OFL.txt`), bundled with the app (`Fonts/`, OFL 1.1,
/// `Geist-OFL.txt`) and registered at
/// launch. Each takes a text style, so Dynamic Type sizes them as the
/// system's faces were; a weight picks Geist's named instance.
nonisolated enum Face {
    /// Every font file bundled with the app, registered for this process.
    static func register() {
        let urls = (Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: nil) ?? [])
            + (Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: "Fonts") ?? [])
        for url in urls {
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }

    static func text(_ style: Font.TextStyle, weight: Font.Weight = .regular) -> Font {
        .custom(name("Geist", weight), size: size(of: style), relativeTo: style)
    }

    static func text(size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .custom(name("Geist", weight), fixedSize: size)
    }

    /// The titles' face (design-system D141, 2026-11-23): Source Serif 4 at
    /// 600 with its optical size pinned at 18, as the desktop's titles, cut
    /// into `Fonts/AlephTitle-*.ttf` by `scripts/title-font.py`. A step
    /// larger than the Geist it replaced (29/26, the desktop's
    /// `--font-title-scale`), since the serif's lowercase is the smaller.
    static func title(_ style: Font.TextStyle) -> Font {
        .custom("AlephTitle-SemiBold", size: size(of: style) * 29 / 26, relativeTo: style)
    }

    static func code(_ style: Font.TextStyle, weight: Font.Weight = .regular) -> Font {
        .custom(name("GeistMono", weight), size: size(of: style), relativeTo: style)
    }

    /// The Mac's modifier keys in code (backlog #1821): Geist Mono has no ⌃ ⌘ ⌥,
    /// and the system's stand-ins draw them at about two thirds of a letter's
    /// height, so they come from the desktop's subset of JetBrains Mono, 'Aleph
    /// Keys' (`Fonts/AlephKeys.ttf`, made by `scripts/keys-font.py`), which
    /// draws them near a capital's height. ⇧ is Geist Mono's own, as on the Mac.
    static let keysName = "AlephKeys-Regular"
    static let keyCharacters: Set<Character> = ["\u{2303}", "\u{2318}", "\u{2325}"]

    static func keys(_ style: Font.TextStyle) -> Font {
        .custom(keysName, size: size(of: style), relativeTo: style)
    }

    /// `code` with each modifier key Geist Mono lacks set in the keys' face, at `style`'s size.
    static func keyed(_ code: AttributedString, _ style: Font.TextStyle) -> AttributedString {
        var out = code
        var i = out.characters.startIndex
        while i < out.characters.endIndex {
            let next = out.characters.index(after: i)
            if keyCharacters.contains(out.characters[i]) { out[i..<next].font = keys(style) }
            i = next
        }
        return out
    }

    /// The tag icon, the desktop's, as one glyph at U+E000 one em of the
    /// text it stands in, its gap to the name inside its advance
    /// (`Fonts/AlephTag.ttf`, made by `scripts/tag-glyph-font.py`).
    static let tagGlyph = "\u{E000}"

    /// The tag icon's font at `scale` of `style`'s size, scaled with it.
    static func tagIcon(_ style: Font.TextStyle, scale: CGFloat = 1) -> Font {
        .custom("AlephTag-Regular", size: size(of: style) * scale, relativeTo: style)
    }

    /// The UIKit font for a navigation bar's titles: Geist at the style's default size, scaled
    /// with the text size the person sets, live (backlog #1806).
    static func uiText(_ style: UIFont.TextStyle, weight: Font.Weight) -> UIFont {
        let base = barPointSize(style, category: .large)
        guard let font = UIFont(name: name("Geist", weight), size: base) else { return .preferredFont(forTextStyle: style) }
        return UIFontMetrics(forTextStyle: style).scaledFont(for: font)
    }

    /// The bar's title in the titles' face (backlog #1881): Aleph Title at the style's default size
    /// times 29/26, as `title` is, scaled with the text size the person sets, live.
    static func uiTitle(_ style: UIFont.TextStyle) -> UIFont {
        let base = barPointSize(style, category: .large) * 29 / 26
        guard let font = UIFont(name: "AlephTitle-SemiBold", size: base) else { return .preferredFont(forTextStyle: style) }
        return UIFontMetrics(forTextStyle: style).scaledFont(for: font)
    }

    /// A bar title's size in points at a text size.
    static func barPointSize(_ style: UIFont.TextStyle, category: UIContentSizeCategory) -> CGFloat {
        UIFont.preferredFont(forTextStyle: style, compatibleWith: UITraitCollection(preferredContentSizeCategory: category)).pointSize
    }

    private static func name(_ family: String, _ weight: Font.Weight) -> String {
        switch weight {
        case .medium: "\(family)-Medium"
        case .semibold: "\(family)-SemiBold"
        case .bold: "\(family)-Bold"
        default: "\(family)-Regular"
        }
    }

    /// How far under its line's top the middle of a capital stands, for Geist or `code`'s Geist Mono in
    /// `style` at `typeSize`: what centres a number on a code block's first line (backlog #145).
    static func capMiddle(code: Bool, _ style: Font.TextStyle, at typeSize: DynamicTypeSize) -> CGFloat {
        guard let base = UIFont(name: name(code ? "GeistMono" : "Geist", .regular), size: size(of: style)) else { return 0 }
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(typeSize))
        let font = UIFontMetrics(forTextStyle: uiStyle(style)).scaledFont(for: base, compatibleWith: traits)
        return font.ascender - font.capHeight / 2
    }

    /// UIKit's text style for a SwiftUI one.
    static func uiStyle(_ style: Font.TextStyle) -> UIFont.TextStyle {
        switch style {
        case .largeTitle: .largeTitle
        case .title: .title1
        case .title2: .title2
        case .title3: .title3
        case .headline: .headline
        case .subheadline: .subheadline
        case .callout: .callout
        case .footnote: .footnote
        case .caption: .caption1
        case .caption2: .caption2
        default: .body
        }
    }

    private static func size(of style: Font.TextStyle) -> CGFloat {
        // The size at the default Dynamic Type, which `relativeTo` scales.
        UIFont.preferredFont(forTextStyle: uiStyle(style), compatibleWith: UITraitCollection(preferredContentSizeCategory: .large)).pointSize
    }
}
