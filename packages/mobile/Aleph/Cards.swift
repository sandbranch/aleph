import SwiftUI

/// A Cards list's cards as the Mac lays them out (backlog #1773, docs/plans/page-layouts.md): how many fit
/// a line, the size a picture is decoded at for its band, and the text of a card's fields. The pictures and
/// the fields a card shows come in the snapshot's `cards`, worked out on the Mac; the phone draws them.
nonisolated enum Cards {
    /// The space between cards, in points.
    static let gap: CGFloat = 12

    /// A card's least width on the Mac, with the gap beside it: the 232 in its column rule.
    static let pitch: CGFloat = 232

    /// A card's corner, the Mac's `--radius-sm`, a squircle, as a picture's under a row.
    static let corner: CGFloat = 11

    /// The room inside a card around its row, the Mac's: 8 above and below, 6 before the bullet, 12 after the text.
    static let inset = EdgeInsets(top: 8, leading: 6, bottom: 8, trailing: 12)

    /// The picture's band, 16:9 to the card's width.
    static let band: CGFloat = 16 / 9

    /// How long a picture decoded for its band takes to fade in, the Mac's `quick`.
    static let fade = 0.15

    /// A card's width in a line `width` points wide that holds `columns` cards, `gap` between each two:
    /// the same for every card of the list, the last line's included.
    static func width(ofLine width: CGFloat, columns: Int) -> CGFloat {
        let n = CGFloat(max(1, columns))
        return max(0, (width - gap * (n - 1)) / n)
    }

    /// The cards in a line over `width` points: the Mac's rule, `max(1, floor((width + 12) / 232))`.
    /// One column at the phone's 353 pt inside its padding.
    static func columns(width: CGFloat) -> Int {
        guard width.isFinite else { return 1 }
        return max(1, Int(((width + gap) / pitch).rounded(.down)))
    }

    /// The cards of a list of `count` in lines of `columns`, by their places in the list: a line ends at its
    /// columns, and before each card `breaks` names, where a group's heading stands over a line of its own,
    /// as the Mac's grid spans a group's head across its lines (backlog #1803).
    static func lines(of count: Int, columns: Int, breaks: Set<Int> = []) -> [Range<Int>] {
        let columns = max(1, columns)
        var out: [Range<Int>] = []
        var start = 0
        while start < count {
            var end = start + 1
            while end < count, end - start < columns, !breaks.contains(end) { end += 1 }
            out.append(start..<end)
            start = end
        }
        return out
    }

    /// The pixels a picture is decoded at, along its longer side, for a card's band `band` points across:
    /// the picture scaled by the larger of the band's ratios to it (it fills the band, cropped), or the
    /// smaller with `fit` (it shows whole), on a screen of `scale` pixels a point, and never more than its own.
    /// Zero for a size it can't read.
    static func decodedPixels(of picture: CGSize, band: CGSize, scale: CGFloat, fit: Bool) -> Int {
        guard picture.width > 0, picture.height > 0, band.width > 0, band.height > 0, scale > 0 else { return 0 }
        let across = band.width / picture.width, down = band.height / picture.height
        let s = fit ? min(across, down) : max(across, down)
        let side = (max(picture.width, picture.height) * s * scale).rounded(.up)
        return Int(min(side, max(picture.width, picture.height)))
    }

    /// A field a card shows: its name and its values as the phone reads them.
    struct Field: Equatable, Sendable {
        let field: String
        let name: String
        let text: String
    }

    /// The text of one of a card's fields: its values joined by commas, each as a search result shows it
    /// (a Date by its field's setting, a formula by its result, a node by its title, a yes/no as Yes or No),
    /// or the time Aleph fills in for a field it sets. Nil when the field is unknown or the card holds no
    /// value in it, and never "Required".
    @MainActor static func fieldText(_ field: String, of node: SnapshotNode, in s: GraphSnapshot) -> String? {
        guard let definition = s.fields[field] else { return nil }
        if let setBy = definition.setBy {
            guard let stamp = FieldTable.time(setBy, of: node, zone: .current) else { return nil }
            return DateLabel.text(stamp, show: .init(definition.dateShow)) ?? stamp
        }
        let values = (node.fields ?? []).filter { $0.field == field }.flatMap(\.values)
            .map { ListInView.text(of: $0, field: field, in: s) }
            .filter { !$0.isEmpty }
        return values.isEmpty ? nil : values.joined(separator: ", ")
    }

    /// The fields a card shows under its text, in the order the snapshot names them, each with a value.
    @MainActor static func fields(of node: SnapshotNode, shown ids: [String], in s: GraphSnapshot) -> [Field] {
        ids.compactMap { id in
            guard let text = fieldText(id, of: node, in: s), let name = s.fields[id]?.name else { return nil }
            return Field(field: id, name: name, text: text)
        }
    }
}

/// What a card adds to the row of its node (rule 10, design-system D155): the picture across its top, whether it
/// shows whole, and the fields under its text. A card is `RowView` with this set, and its `fresh` washes the card's ground.
nonisolated struct CardDress: Sendable, Equatable {
    /// The picture's path in the folder; a card with none draws no band.
    var picture: String? = nil
    /// The picture shows whole in its band, on the band's ground; else it fills the band, cropped at its centre.
    var fit = false
    /// The fields it shows under its text, one a line.
    var fields: [Cards.Field] = []
}

/// A line of a Cards list's cards (design-system D155): each card the row of its node dressed as a card
/// (`RowView`'s `card`), `Cards.gap` apart, of equal widths, the last line's as wide as the others', and all as
/// tall as the line's tallest. A line under an opened row stands at its depth, with the outline's guides.
struct CardLineView: View {
    let line: VisibleRow
    /// The list laid out as Cards, whose `cards` say what each card draws.
    let list: SnapshotNode
    /// The cards of a search new since it was last looked at.
    var fresh: Set<String> = []

    @Environment(Graph.self) private var graph

    var body: some View {
        CardLine(columns: line.columns) {
            ForEach(line.cards ?? []) { slot in
                if let s = graph.snapshot, let node = s.nodes[slot.node].map({ slot.drawn ? DrawnTemplate.asCopy($0) : $0 }) {
                    RowView(row: row(of: slot), node: node, isOpen: false, fresh: fresh.contains(slot.node), card: dress(of: slot, node, in: s)) {}
                }
            }
        }
        // Half the gap above and below, so the lines stand a gap apart, as the cards in a line do.
        .padding(.vertical, Cards.gap / 2)
        .padding(.leading, CGFloat(line.depth) * RowView.indent)
        .background(alignment: .leading) { RowGuides(depth: line.depth) }
    }

    /// The row a card stands for, as the outline would list it, at the card's own level.
    private func row(of slot: CardSlot) -> VisibleRow {
        var row = VisibleRow(id: slot.id, node: slot.node, depth: 0, clone: slot.clone, cycle: slot.cycle)
        row.parent = line.parent
        row.holds = slot.holds
        row.list = line.list
        row.drawn = slot.drawn
        return row
    }

    /// A drawn card has no picture or field of its own: the list's `cards` name none for it, and its copy holds no field.
    private func dress(of slot: CardSlot, _ node: SnapshotNode, in s: GraphSnapshot) -> CardDress {
        let cards = list.cards
        return CardDress(
            picture: cards?.pictures?[slot.node], fit: cards?.fit == true,
            fields: Cards.fields(of: node, shown: cards?.fields?[slot.node] ?? [], in: s)
        )
    }
}

/// A line's cards side by side, each `Cards.width(ofLine:columns:)` wide and as tall as the tallest, so their
/// frames line up across the line.
private struct CardLine: Layout {
    let columns: Int

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? CGFloat(columns) * Cards.pitch - Cards.gap
        let card = Cards.width(ofLine: width, columns: columns)
        let height = subviews.map { $0.sizeThatFits(ProposedViewSize(width: card, height: nil)).height }.max() ?? 0
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let card = Cards.width(ofLine: bounds.width, columns: columns)
        for (i, view) in subviews.enumerated() {
            view.place(
                at: CGPoint(x: bounds.minX + CGFloat(i) * (card + Cards.gap), y: bounds.minY),
                proposal: ProposedViewSize(width: card, height: bounds.height)
            )
        }
    }
}

/// A card's picture (design-system D165): a band across the card's top, flush with its sides, 16:9 to its width,
/// the picture cropped at its centre, or whole on the band's ground with Fit. The band holds its room in the code
/// ground until the picture is drawn, decoded off the main thread at the band's size (`PictureLoader`,
/// `Cards.decodedPixels`), then the picture fades in over 0.15 s; one drawn before shows at once. A picture the
/// phone can't read yet says why in one line on the ground. A tap on it is the card's: it opens the card's node.
struct CardPicture: View {
    let path: String
    let fit: Bool

    @Environment(Graph.self) private var graph
    @Environment(\.displayScale) private var scale
    @State private var found: PictureLoader.Found?
    @State private var image: UIImage?
    /// The band's size once laid out: the size the picture is decoded for.
    @State private var band: CGSize = .zero

    var body: some View {
        let url = graph.workspace.flatMap { Cover.fileURL(path, in: $0) }
        let loader = PictureLoader.shared
        // What a card scrolled back into view already knows, so it draws at once.
        let size = found?.size ?? url.flatMap(loader.size(of:))
        let pixels = size.map { Cards.decodedPixels(of: $0, band: band, scale: scale, fit: fit) } ?? 0
        let drawn = image ?? url.flatMap { loader.drawn($0)?.image }
        Ink.codeGround
            .aspectRatio(Cards.band, contentMode: .fit)
            .overlay {
                if let drawn {
                    Image(uiImage: drawn)
                        .resizable()
                        .aspectRatio(contentMode: fit ? .fit : .fill)
                        .allowsHitTesting(false)
                        .transition(.opacity)
                } else if let words = PictureWords.line(for: found) {
                    Text(words)
                        .font(Face.text(.footnote))
                        .foregroundStyle(Ink.muted)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .padding(12)
                }
            }
            .clipped()
            .onGeometryChange(for: CGSize.self) { $0.size } action: { band = $0 }
            .task(id: graph.readAt) {
                guard let url else { return }
                await loader.follow(url) { found = $0 }
            }
            .task(id: pixels) {
                guard let url else { return }
                await draw(url, pixels: pixels)
            }
            // Out of view, the card lets its drawing go: the loader's cache keeps it while memory allows.
            .onDisappear { image = nil }
            .accessibilityHidden(true)
    }

    /// Its drawing at `pixels`, faded in when it had to wait for it. The fade moves nothing, so it stays with
    /// reduced motion, as the Mac's does.
    private func draw(_ url: URL, pixels: Int) async {
        guard pixels > 0 else { return }
        if let kept = PictureLoader.shared.drawn(url), kept.pixels >= pixels {
            image = kept.image
            return
        }
        let loaded = await PictureLoader.shared.image(url, pixels: pixels)
        if Task.isCancelled { return }
        guard let loaded else {
            found = .unreadable
            return
        }
        withAnimation(.easeOut(duration: Cards.fade)) { image = loaded }
    }
}

/// A card's fields under its text, one a line, as the Mac's stacked details: the field's name in the faint ink,
/// then its values in the muted ink, cut to the line, in the caption face.
struct CardFields: View {
    let fields: [Cards.Field]

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(fields, id: \.field) { field in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(field.name)
                        .foregroundStyle(Ink.muted)
                        .lineLimit(1)
                        .layoutPriority(1)
                    Text(field.text)
                        .foregroundStyle(Ink.muted)
                        .lineLimit(1)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .font(Face.text(.caption))
    }
}
