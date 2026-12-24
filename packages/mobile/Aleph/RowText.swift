import SwiftUI

// A row's text as the phone draws it: the snapshot's runs, with their
// emphasis, links and code, each web link with its site's icon before it,
// and the row's tags after it.

nonisolated enum RowText {
    private static let scheme = "aleph-node"

    /// The link a run to a node carries; the root view opens its node.
    static func url(of id: String) -> URL {
        URL(string: "\(scheme):\(id)")!
    }

    static func node(of url: URL) -> String? {
        url.scheme == scheme ? String(url.absoluteString.dropFirst(scheme.count + 1)) : nil
    }

    /// The node's text, its runs when it has markup, struck through when it is
    /// a done task. A tag's own row shows its name as the desktop does, `_` as a space.
    /// A web link has its site's icon before it, from `icons`, or a globe
    /// (docs/plans/web-link-pill.md).
    /// A search's result passes `marks`, what it found, and `from`, where its
    /// text starts (`MatchLine.cut`), both in UTF-16 offsets of the text.
    /// `keys` is the face the modifier keys outside code take (`RowFace.keys`).
    static func text(
        of node: SnapshotNode, tags: [String: Tag], icons: [String: UIImage] = [:], isTag: Bool = false, showTags: Bool = true,
        marks: [Range<Int>] = [], from: Int = 0, calendarName: String? = nil, linkIcon: (String) -> String? = { _ in nil },
        linkLook: (String) -> LinkLook.Look = { _ in .accent }, keys: Font? = nil
    ) -> Text {
        let pieces = pieces(of: node, tags: tags, isTag: isTag, showTags: showTags, marks: marks, from: from, calendarName: calendarName, linkIcon: linkIcon, linkLook: linkLook)
        if let whole = joined(pieces, keys: keys) { return Text(whole) }
        return pieces.reduce(Text(verbatim: "")) { out, piece in
            switch piece {
            case .text(let a): Text("\(out)\(chipText(keys.map { RowFace.keyed(a, $0) } ?? a))")
            case .icon(let href): Text("\(out)\(icon(for: href, icons: icons))")
            }
        }
    }

    /// The pieces as one attributed string, drawn as their Texts joined would be, when none is a web link's icon, a
    /// tag chip or inline code, which only a Text can carry (`chipText`); else nil. Texts joined by interpolation are a
    /// localized key, whose format SwiftUI scans each time it lays the row out (backlog #1818).
    static func joined(_ pieces: [Piece], keys: Font?) -> AttributedString? {
        var out = AttributedString()
        for piece in pieces {
            guard case .text(let a) = piece, !a.runs[TagChipKey.self, CodeSpanKey.self].contains(where: { $0.0 != nil || $0.1 != nil }) else { return nil }
            out += keys.map { RowFace.keyed(a, $0) } ?? a
        }
        return out
    }

    /// What a row's text is drawn from, in order: its text, and a mark
    /// before each web link.
    enum Piece: Equatable {
        case text(AttributedString)
        case icon(href: String)
    }

    static func pieces(
        of node: SnapshotNode, tags: [String: Tag], isTag: Bool = false, showTags: Bool = true,
        marks: [Range<Int>] = [], from: Int = 0, calendarName: String? = nil, linkIcon: (String) -> String? = { _ in nil },
        linkLook: (String) -> LinkLook.Look = { _ in .accent }
    ) -> [Piece] {
        let done = node.task == "done"
        func styled(_ run: AttributedString) -> Piece {
            var a = run
            if done {
                a.strikethroughStyle = Text.LineStyle(pattern: .solid, color: Ink.faint)
                a.foregroundColor = Ink.muted
            }
            return .text(a)
        }
        var out: [Piece] = []
        // A cut row starts with "…", as on Cmd+F.
        if from > 0 { out.append(styled(AttributedString("…"))) }
        // The node's own icon, before its name and no part of it: the offsets below start after it.
        if from == 0, let icon = node.icon { out.append(.text(iconMark(icon))) }
        // The offset of each stretch in the text as drawn.
        var o = 0
        // `whole`: what is drawn stands for `s` and is no part of it, a
        // formula's value: a mark touching `s` colours all of it.
        func add(_ s: String, _ run: AttributedString, icon href: String? = nil, whole: Bool = false) {
            let length = s.utf16.count
            defer { o += length }
            // Before the cut: left out, with its icon.
            if o + length <= from { return }
            var a = run
            if whole {
                // `MatchLine.cut` stops inside no formula.
                if marks.contains(where: { $0.lowerBound < o + length && $0.upperBound > max(o, from) }) {
                    a.backgroundColor = Ink.mark
                }
                out.append(styled(a))
                return
            }
            if o < from {
                // Only a plain text run reaches here: `MatchLine.cut` stops inside no other kind.
                guard let kept = Range(NSRange(location: from - o, length: length - (from - o)), in: a) else { return }
                a = AttributedString(a[kept])
            } else if let href {
                out.append(.icon(href: href))
            }
            let start = max(o, from)
            for m in marks where m.lowerBound < o + length && m.upperBound > start {
                let lo = max(m.lowerBound, start) - start
                let hi = min(m.upperBound, o + length) - start
                if let r = Range(NSRange(location: lo, length: hi - lo), in: a) { a[r].backgroundColor = Ink.mark }
            }
            out.append(styled(a))
        }
        if isTag {
            let name = node.title.replacingOccurrences(of: "_", with: " ")
            add(name, AttributedString(name))
        } else if let runs = node.runs {
            for (i, run) in runs.enumerated() {
                // A link's target's icon, before the link, where the text is not cut away.
                if case .link(let target) = run.kind, o >= from, let icon = linkIcon(target) {
                    out.append(.text(iconMark(icon)))
                }
                if case .web(let href) = run.kind {
                    add(run.s, attributed(run), icon: href)
                } else if formulaShown(run) != nil {
                    add(run.s, attributed(run), whole: true)
                } else if case .link(let target) = run.kind {
                    add(run.s, attributed(run, look: linkLook(target)))
                } else if case .file = run.kind {
                    // A file's name, with the room the Mac's chip has on either side where a word
                    // or another name touches it. The spaces are no part of the text a search marks.
                    let next = runs.indices.contains(i + 1) ? runs[i + 1] : nil
                    let room = nameRoom(
                        after: i > 0 ? drawn(runs[i - 1]).last : nil,
                        before: next.flatMap { if case .file = $0.kind { nil } else { drawn($0).first } }
                    )
                    if room.before, o > from { out.append(styled(AttributedString(" "))) }
                    add(run.s, attributed(run))
                    if room.after, o > from { out.append(styled(AttributedString(" "))) }
                } else if case .code = run.kind {
                    // Its ground is drawn under it, with round corners and room on each side (`CodeGround`).
                    var a = attributed(run)
                    a[CodeSpanKey.self] = CodeSpan(index: i)
                    add(run.s, a)
                } else {
                    add(run.s, attributed(run))
                }
            }
        } else if let calendarName, marks.isEmpty, from == 0 {
            // A Calendar node's heading as the Mac names it. A search's marks and cut are offsets in the heading, so a result keeps it.
            add(node.title, AttributedString(calendarName))
        } else {
            add(node.title, AttributedString(node.title))
        }
        if showTags, let names = node.tags, !names.isEmpty {
            out.append(.text(tagChips(names, tags: tags, links: true)))
        }
        return out
    }

    /// A title with the node's icon before it, as a row draws it: for the pinned list and the bar's title.
    static func titled(_ title: String, icon: String?) -> String {
        guard let icon, !icon.isEmpty else { return title }
        // A word space, no-break, so the icon reads apart from the title and never parts from it.
        return icon + "\u{00A0}" + title
    }

    /// Whether a file's name in a sentence takes a space before it and after it.
    /// The Mac draws the name as a chip with room on either side, and the phone
    /// draws it as text, so a name typed against a word would run into it
    /// (backlog #1771). A space goes before the name when the character before
    /// it is no space and no opening bracket or quote, and after it when the
    /// character after it is a letter or a number. Punctuation that ends a phrase
    /// stays against the name, and a name with spaces around it stays as it is.
    static func nameRoom(after previous: Character?, before next: Character?) -> (before: Bool, after: Bool) {
        let before = previous.map { !$0.isWhitespace && !opening.contains($0) } ?? false
        let after = next.map { $0.isLetter || $0.isNumber } ?? false
        return (before, after)
    }

    private static let opening: Set<Character> = ["(", "[", "{", "“", "‘", "\"", "'", "«", "/"]

    /// A run's text as drawn: a formula's value in place of its text.
    private static func drawn(_ run: SnapshotRun) -> String {
        formulaShown(run).map { String($0.characters) } ?? run.s
    }

    /// An icon before a name: the emoji and a no-break space.
    static func iconMark(_ icon: String) -> AttributedString {
        // The Mac leaves a quarter em after a node's icon; a no-break space is that wide.
        AttributedString(icon + "\u{00A0}")
    }

    /// The row's text alone, its marks left out.
    static func string(
        of node: SnapshotNode, tags: [String: Tag], isTag: Bool = false, showTags: Bool = true,
        marks: [Range<Int>] = [], from: Int = 0, linkIcon: (String) -> String? = { _ in nil },
        linkLook: (String) -> LinkLook.Look = { _ in .accent }
    ) -> AttributedString {
        pieces(of: node, tags: tags, isTag: isTag, showTags: showTags, marks: marks, from: from, linkIcon: linkIcon, linkLook: linkLook).reduce(into: AttributedString()) { out, piece in
            if case .text(let a) = piece { out += a }
        }
    }

    /// A note with what a search found marked, from "…" at `from` when it is cut.
    static func marked(_ text: String, _ marks: [Range<Int>], from: Int = 0) -> AttributedString {
        let units = Array(text.utf16)
        let start = min(max(0, from), units.count)
        var a = AttributedString(String(decoding: units[start...], as: UTF16.self))
        for m in marks where m.upperBound > start {
            let lo = max(m.lowerBound, start) - start
            let hi = min(m.upperBound, units.count) - start
            if hi > lo, let r = Range(NSRange(location: lo, length: hi - lo), in: a) { a[r].backgroundColor = Ink.mark }
        }
        return start > 0 ? AttributedString("…") + a : a
    }

    /// A search result's tags as chips, for the line under its text: the
    /// chips' gap before the first left out, so the line starts with a chip. Nil with no tags.
    static func chips(_ names: [String]?, of tags: [String: Tag]) -> AttributedString? {
        guard let names, !names.isEmpty else { return nil }
        var out = tagChips(names, tags: tags, links: true)
        out.removeSubrange(out.startIndex..<out.characters.index(out.startIndex, offsetBy: 1))
        return out
    }

    /// The site a web link's address names, its host with `www.` off: the
    /// snapshot's `siteIcons` key, as the desktop's `previewSiteOf`.
    static func site(of href: String) -> String? {
        guard let url = URL(string: href), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = url.host?.lowercased() else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    /// A web link's mark before its text: its site's icon, its centre on the
    /// capitals' as the desktop's, or a globe in the link's ink a step lighter.
    static func icon(for href: String, icons: [String: UIImage]) -> Text {
        let gap = Text(verbatim: "\u{2009}")
        if let site = site(of: href), let image = icons[site] {
            return Text("\(Text(Image(uiImage: image)).baselineOffset(-2))\(gap)")
        }
        return Text("\(Text(Image(systemName: "globe")).foregroundColor(Ink.accent.opacity(0.7)))\(gap)")
    }

    /// The snapshot's icons as images 16 points across, decoded once a read; one
    /// the phone can't draw (a drawing in SVG) is left out, and its links show the globe.
    static func icons(of snapshot: GraphSnapshot) -> [String: UIImage] {
        var out: [String: UIImage] = [:]
        for (site, url) in snapshot.siteIcons ?? [:] {
            guard let comma = url.firstIndex(of: ","), url[..<comma].hasSuffix(";base64"),
                  let data = Data(base64Encoded: String(url[url.index(after: comma)...])),
                  let image = UIImage(data: data), let cg = image.cgImage else { continue }
            out[site] = UIImage(cgImage: cg, scale: CGFloat(max(cg.width, cg.height)) / 16, orientation: .up)
        }
        return out
    }

    /// The tags as chips after the text: the tag icon and the name in its
    /// colour on its ground, as the desktop's chip draws them (# is only the
    /// key that starts a tag; your Inbox of 2026-11-13). The icon is a glyph
    /// of a font of its own, so a chip stays text and wraps with the row
    /// (your answer of 2026-11-15). Each chip carries `TagChipKey`, and
    /// `TagChipGrounds` draws its ground with round corners (backlog #1777).
    ///
    /// With `links`, a chip opens its tag's page, as a link in the text opens its node
    /// (`url(of:)`), and keeps its look: the ink and ground are set, so the link adds none
    /// (backlog #1891). A tag the snapshot doesn't name has no page, and its chip leaves a tap to the row.
    static func tagChips(_ names: [String], tags: [String: Tag], links: Bool = false) -> AttributedString {
        var out = AttributedString()
        var gap = AttributedString(" ")
        gap.font = Face.tagIcon(.footnote)
        for (index, name) in names.enumerated() {
            out += gap
            let paint = TagColors.paint(tags[name]?.color)
            var pad = AttributedString(chipPad)
            pad.font = Face.tagIcon(.footnote)
            var icon = AttributedString(Face.tagGlyph)
            icon.font = Face.tagIcon(.footnote)
            var label = AttributedString(unbroken(name))
            label.font = Face.text(.footnote, weight: .medium)
            var chip = pad + icon + label + pad
            chip.foregroundColor = paint.text
            if links, let id = tags[name]?.id { chip.link = url(of: id) }
            chip[TagChipKey.self] = TagChip(index: index, ground: paint.ground)
            out += chip
        }
        return out
    }

    /// The space before each chip: a space set in the tag icon's font, which
    /// makes it the desktop's 4 px at the chip's 12 px caption (a third of an
    /// em), between two chips and between the text and the first. A line
    /// breaks at it and drops it at the edge, as at any space (backlog #1786).
    ///
    /// A chip's padding on each side, the desktop's 6 px at its 12 px
    /// caption: a blank glyph of the tag icon's font, half an em
    /// (`scripts/tag-glyph-font.py`). It is no space, so the line never
    /// breaks beside it: a thin space let the line break inside the chip,
    /// which left a sliver of its ground at the end of one line, and a
    /// trailing no-break space hangs past the column's edge.
    static let chipPad = "\u{E001}"

    /// A tag's name as its chip shows it: `_` and spaces as no-break spaces,
    /// and a word joiner (U+2060) wherever Unicode's rules let a line break,
    /// after a hyphen or a slash, or beside an ideograph, so a chip moves to
    /// the next line whole.
    static func unbroken(_ name: String) -> String {
        let shown = name.replacingOccurrences(of: "_", with: "\u{00A0}").replacingOccurrences(of: " ", with: "\u{00A0}")
        // Read between the icon and the padding, its neighbours in the chip,
        // so a break at either edge of the name counts too, as before an ideograph.
        let read = Face.tagGlyph + shown + chipPad
        let units = Array(read.utf16)
        var out: [UInt16] = []
        var last = 0
        for at in breaks(in: read) {
            out += units[last..<at]
            out.append(0x2060)
            last = at
        }
        out += units[last...]
        return String(decoding: out.dropFirst().dropLast(), as: UTF16.self)
    }

    /// Where a line may break inside `s`, in UTF-16 offsets: the start of
    /// each of its line-break segments after the first.
    static func breaks(in s: String) -> [Int] {
        let length = s.utf16.count
        guard length > 0 else { return [] }
        let tokenizer = CFStringTokenizerCreate(nil, s as CFString, CFRange(location: 0, length: length), kCFStringTokenizerUnitLineBreak, nil)
        var out: [Int] = []
        while CFStringTokenizerAdvanceToNextToken(tokenizer) != [] {
            let at = CFStringTokenizerGetCurrentTokenRange(tokenizer).location
            if at > 0 { out.append(at) }
        }
        return out
    }

    static func attributed(_ run: SnapshotRun, look: LinkLook.Look = .accent) -> AttributedString {
        var a: AttributedString
        switch run.kind {
        case .text:
            a = formulaShown(run) ?? AttributedString(run.s)
        case .code:
            a = AttributedString(run.s)
            // The desktop's 0.92 em, its modifier keys from the keys' face.
            a.font = Face.code(.callout)
            a = Face.keyed(a, .callout)
        case .link(let id):
            a = link(run.s, to: id, look: look)
        case .web(let href):
            // Its site's icon goes before it (`icon`), where the ↗ went after.
            a = AttributedString(run.s)
            a.link = URL(string: href)
            a.underlineStyle = Text.LineStyle(pattern: .solid, color: Ink.accentEdge)
        case .file:
            a = AttributedString(run.s)
            a.foregroundColor = Ink.muted
        }
        var intent: InlinePresentationIntent = []
        for em in run.em ?? [] {
            switch em {
            case "bold": intent.insert(.stronglyEmphasized)
            case "italic": intent.insert(.emphasized)
            case "strike": intent.insert(.strikethrough)
            case "underline": a.underlineStyle = .single
            case "highlight": a.backgroundColor = Ink.highlight
            default: break
            }
        }
        if !intent.isEmpty { a.inlinePresentationIntent = intent }
        return a
    }

    /// A link to a node as its target's look draws it: in the target's tag colour, its line a wash of it,
    /// or struck through and faint with no link when the target is gone, as the desktop's `.inline-link`.
    static func link(_ text: String, to id: String, look: LinkLook.Look) -> AttributedString {
        var a = AttributedString(text)
        switch look {
        case .accent:
            a.link = url(of: id)
            a.underlineStyle = Text.LineStyle(pattern: .solid, color: Ink.accentEdge)
        case .tinted(let light, let dark):
            let paint = TagColors.link((light, dark))
            a.link = url(of: id)
            a.foregroundColor = paint.ink
            a.underlineStyle = Text.LineStyle(pattern: .solid, color: paint.edge)
        case .trashed:
            // The hairline stays under it, as on the desktop; a tap opens nothing.
            a.foregroundColor = Ink.muted
            a.strikethroughStyle = Text.LineStyle(pattern: .solid, color: Ink.faint)
            a.underlineStyle = Text.LineStyle(pattern: .solid, color: Ink.accentEdge)
        }
        return a
    }

    /// A formula in a sentence as FormulaRest draws a result
    /// (docs/plans/fx5-formulas-in-a-sentence.md 2.17): its value in the
    /// row's ink, or its error's token in the danger ink. Nil while the Mac
    /// works it out, and the run draws its formula as text.
    static func formulaShown(_ run: SnapshotRun) -> AttributedString? {
        if let token = run.formula?.error?.token {
            var a = AttributedString(token)
            a.foregroundColor = Ink.danger
            return a
        }
        return run.formula?.value.map { AttributedString($0) }
    }

    /// Whether the row's whole text is one link to a node: the desktop's sole-link row, a diamond.
    static func isSoleLink(_ node: SnapshotNode) -> Bool {
        guard let runs = node.runs, runs.count == 1, case .link = runs[0].kind else { return false }
        return true
    }
}
