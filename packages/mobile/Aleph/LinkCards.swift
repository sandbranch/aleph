import SwiftUI

// A web link's card under its row, as the Mac shows one (docs/plans/web-link-pill.md,
// backlog #1772): the page's title, two lines at most, and its site, with the page's
// picture at its right where the Mac shows one (#1788); a tap opens the address. The
// snapshot carries the pages of the cards the Mac shows, by address, and the phone draws
// a card for each web link of a row whose page it carries, in the order the text names
// them, as the Mac lists a row's cards. The row's text stays what the file holds, as on
// the Mac, which writes a page's title into the file when it labels a link. The picture
// is a copy the Mac shrank into the folder's `.aleph/link-pictures/`: read off the main
// thread through the pictures' loader, and left out while its file is missing.

nonisolated enum LinkCards {
    /// The web addresses a row's text names whose pages the snapshot carries, each once, in the text's order.
    static func addresses(of node: SnapshotNode, pages: [String: LinkPreview]) -> [String] {
        guard !pages.isEmpty else { return [] }
        var seen = Set<String>()
        return (node.runs ?? []).compactMap { run in
            guard case .web(let href) = run.kind, pages[href] != nil, seen.insert(href).inserted else { return nil }
            return href
        }
    }

    /// The site a card names under its title: the site's own name, or the address's host, `www.` off, as on the Mac.
    static func site(of href: String, page: LinkPreview) -> String {
        page.siteName ?? RowText.site(of: href) ?? href
    }

    /// The Mac's card picture, 96 by 64 (`.web-embed-card-image`), at the card's right and top.
    static let pictureSize = CGSize(width: 96, height: 64)
    /// The Mac's corner on it, `--radius-xs`, a squircle.
    static let pictureCorner: CGFloat = 7
    /// The Mac's room between the card's words and its picture, `--space-4`.
    static let pictureGap: CGFloat = 8

    /// The file of a card's picture: in the folder's `.aleph/link-pictures/` alone, a file
    /// name with no folder below it, since the snapshot is a file anyone can edit.
    static func pictureURL(of page: LinkPreview, in folder: URL) -> URL? {
        guard let path = page.picture else { return nil }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0] == ".aleph", parts[1] == "link-pictures",
              let name = parts.last, !name.isEmpty, name != ".", name != "..", !name.contains("\\")
        else { return nil }
        return folder.appending(path: path)
    }

    /// Whether the card keeps its picture's box: while the file is looked for, downloaded
    /// or drawn. A file missing or unreadable leaves the card as it is with no picture.
    static func holdsPicture(_ found: PictureLoader.Found?) -> Bool {
        switch found {
        case .missing, .unreadable: false
        case .ready, .downloading, nil: true
        }
    }

    /// The pixels the picture is decoded at along its longer side: its box on a screen of `scale` pixels a point.
    static func picturePixels(scale: CGFloat) -> Int {
        Int((max(pictureSize.width, pictureSize.height) * scale).rounded(.up))
    }
}

/// The cards under a row: one for each web link whose page the snapshot carries.
struct LinkCardsView: View {
    let node: SnapshotNode

    @Environment(Graph.self) private var graph

    var body: some View {
        let pages = graph.snapshot?.linkPreviews ?? [:]
        let hrefs = LinkCards.addresses(of: node, pages: pages)
        if !hrefs.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(hrefs, id: \.self) { href in
                    if let page = pages[href] {
                        LinkCardView(href: href, page: page)
                    }
                }
            }
            .padding(.vertical, 4)
        }
    }
}

/// One page's card: its title, or for a page behind a sign-in its address, then its
/// site, in a box with the Mac's hairline and corner, and the page's picture at its right
/// when the snapshot names one. A tap opens the address.
struct LinkCardView: View {
    let href: String
    let page: LinkPreview

    @Environment(Graph.self) private var graph
    @Environment(\.openURL) private var openURL
    @Environment(\.displayScale) private var scale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Where the picture's file stands, and its drawing once decoded.
    @State private var found: PictureLoader.Found?
    @State private var image: UIImage?

    /// The Mac's card corner, `--radius-sm`.
    static let corner: CGFloat = 11

    var body: some View {
        let picture = graph.workspace.flatMap { LinkCards.pictureURL(of: page, in: $0) }
        Button {
            if let url = URL(string: href) { openURL(url) }
        } label: {
            HStack(alignment: .top, spacing: LinkCards.pictureGap) {
                words
                if let picture, LinkCards.holdsPicture(found) {
                    pictureBox(image ?? PictureLoader.shared.drawn(picture)?.image)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .contentShape(RoundedRectangle(cornerRadius: Self.corner, style: .continuous))
        }
        .buttonStyle(CardPress())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Spoken.card(href: href, page: page))
        .accessibilityAddTraits(.isLink)
        .accessibilityHint("Opens the page")
        .task(id: PictureAsk(url: picture, readAt: graph.readAt, scale: scale)) { await load(picture) }
        // Out of view, the card lets its drawing go: the loader's cache keeps it while memory allows.
        .onDisappear { image = nil }
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let title = page.title {
                Text(title)
                    .font(Face.text(.subheadline, weight: .semibold))
                    .foregroundStyle(Ink.ink)
                    .lineLimit(2)
            } else {
                Text(href)
                    .font(Face.text(.footnote))
                    .foregroundStyle(Ink.muted)
                    .lineLimit(2)
                    .truncationMode(.middle)
            }
            Text(LinkCards.site(of: href, page: page))
                .font(Face.text(.footnote))
                .foregroundStyle(Ink.muted)
                .lineLimit(1)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The picture's box, at the Mac's size and corner: the drawing filling it, cut to it as the
    /// Mac's `object-fit: cover` cuts it, or a quiet ground of its shape until it is drawn. A
    /// see-through picture shows the card's own ground through it, as on the Mac.
    private func pictureBox(_ drawn: UIImage?) -> some View {
        ZStack {
            if let drawn {
                Image(uiImage: drawn)
                    .resizable()
                    .scaledToFill()
                    .transition(.opacity)
            } else {
                Ink.codeGround
            }
        }
        .frame(width: LinkCards.pictureSize.width, height: LinkCards.pictureSize.height)
        .clipShape(.rect(cornerRadius: LinkCards.pictureCorner, style: .continuous))
        .accessibilityHidden(true)
    }

    /// The picture's file, then its drawing at the box's size, both off the main thread; while
    /// iCloud downloads it, asked again each second the card is in view.
    private func load(_ url: URL?) async {
        guard let url else { return }
        let loader = PictureLoader.shared
        var now = await loader.find(url)
        while now == .downloading {
            found = now
            try? await Task.sleep(for: .seconds(1))
            if Task.isCancelled { return }
            now = await loader.find(url)
        }
        found = now
        guard now.size != nil else { return }
        let pixels = LinkCards.picturePixels(scale: scale)
        if let kept = loader.drawn(url), kept.pixels >= pixels {
            image = kept.image
            return
        }
        let loaded = await loader.image(url, pixels: pixels)
        if Task.isCancelled { return }
        guard let loaded else {
            found = .unreadable
            return
        }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { image = loaded }
    }
}

/// What a card's picture is read again for: another file, a snapshot read again, another screen.
private struct PictureAsk: Equatable {
    let url: URL?
    let readAt: Date?
    let scale: CGFloat
}

/// The card's box: the Mac's hairline, and the pressed ground the Mac's card takes under the pointer.
/// A kept page's card takes it too (`KeptPageCard`).
struct CardPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: LinkCardView.corner, style: .continuous)
        configuration.label
            .background(configuration.isPressed ? Ink.surfaceActive : Color.clear, in: shape)
            .overlay(shape.strokeBorder(Ink.rule, lineWidth: 1))
    }
}
