import SwiftUI
import QuickLook

/// A row's figures, under its text and above its note, as the Mac draws them,
/// in the order its text holds them (backlog #1771): its pictures, its videos
/// as their posters, its PDFs as their first pages and its kept pages as cards
/// (`Figure.items`). The name stays in the text above,
/// as the Mac's chip does.
struct RowPictures: View {
    let node: SnapshotNode

    var body: some View {
        let items = Figure.items(of: node)
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(items, id: \.path) { item in
                    Group {
                        switch item.kind {
                        case .picture: PictureFigure(path: item.path, name: Spoken.fileName(item.label, path: item.path))
                        case .video, .pdf: MediaFigure(path: item.path, kind: item.kind, name: Spoken.fileName(item.label, path: item.path))
                        case .page: KeptPageCard(path: item.path, title: item.label)
                        }
                    }
                    // The Mac's 4 px above and below each figure (`--space-2`).
                    .padding(.vertical, 4)
                }
            }
        }
    }
}

/// What a page shows full screen, set by a tap on one of its figures: a picture
/// or a PDF in Quick Look, or a kept page in its viewer.
@Observable
final class PictureShow {
    var url: URL?
    var page: KeptPageShow?
}

/// One picture under a row: drawn at the size the Mac draws it, decoded off the
/// main thread at that size once the row comes near the screen. Until it is
/// drawn, a quiet ground of its shape; a picture the phone can't read yet says
/// why in one line. A tap shows it full screen.
struct PictureFigure: View {
    let path: String
    /// What VoiceOver calls it: its file's name, as the row's text names it (`Spoken.fileName`).
    let name: String

    @Environment(Graph.self) private var graph
    @Environment(PictureShow.self) private var show: PictureShow?
    @Environment(\.displayScale) private var scale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var found: PictureLoader.Found?
    @State private var image: UIImage?
    /// The size it draws at, once laid out: the size it is decoded for.
    @State private var shown: CGSize = .zero

    var body: some View {
        if let url = graph.workspace.flatMap({ Cover.fileURL(path, in: $0) }) {
            let loader = PictureLoader.shared
            // What a row scrolled back into view already knows, so it lays out at its size at once.
            let size = found?.size ?? loader.size(of: url)
            let pixels = size.map { Picture.decodedPixels(shown: shown, scale: scale, of: $0) } ?? 0
            content(url, size: size, drawn: image ?? loader.drawn(url)?.image)
                .task(id: graph.readAt) { await loader.follow(url) { found = $0 } }
                .task(id: pixels) { await draw(url, pixels: pixels) }
                // Out of view, the row lets its drawing go: the loader's cache keeps it while memory allows.
                .onDisappear { image = nil }
        }
    }

    @ViewBuilder
    private func content(_ url: URL, size: CGSize?, drawn: UIImage?) -> some View {
        if let size {
            PictureBox(pixels: size) {
                ZStack {
                    if let drawn {
                        Image(uiImage: drawn)
                            .resizable()
                            .transition(.opacity)
                    } else {
                        Ink.codeGround
                        if let words = PictureWords.line(for: found) { note(words).padding(8) }
                    }
                }
                .clipShape(.rect(cornerRadius: Picture.corner, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: Picture.corner, style: .continuous)
                        .strokeBorder(Ink.rule, lineWidth: 1)
                }
            }
            .onGeometryChange(for: CGSize.self) { $0.size } action: { shown = $0 }
            .contentShape(.rect)
            .onTapGesture { show?.url = url }
            .accessibilityElement()
            .accessibilityLabel(Spoken.figure(.picture, name: name))
            .accessibilityAddTraits([.isImage, .isButton])
            .accessibilityHint("Shows it full screen")
        } else if let words = PictureWords.line(for: found) {
            note(words)
        } else {
            // Its size is a moment away: a view of no size, so the tasks that find it run.
            Color.clear.frame(width: 0, height: 0)
        }
    }

    private func note(_ words: String) -> some View {
        Text(words)
            .font(Face.text(.footnote))
            .foregroundStyle(Ink.muted)
            .lineLimit(1)
    }

    /// Its drawing at `pixels`, faded in when it had to wait for it.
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
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { image = loaded }
    }
}

/// A picture's box: the size `Picture.shownSize` gives for the column it is offered,
/// so a row lays out at its height on the first pass.
private struct PictureBox: Layout {
    let pixels: CGSize

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let column = proposal.width ?? pixels.width
        return Picture.shownSize(of: pixels, column: column.isFinite ? column : pixels.width)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for view in subviews { view.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size)) }
    }
}

/// The line a figure shows in its place while the phone can't draw it, naming
/// the file by what it is: "this picture", "this video".
nonisolated enum PictureWords {
    static func line(for found: PictureLoader.Found?, kind: Figure.Kind = .picture) -> String? {
        let noun = kind.noun
        return switch found {
        case .downloading: "iCloud is still downloading this \(noun)…"
        case .missing: "This \(noun) isn’t in the workspace folder."
        case .unreadable: kind == .video ? "Aleph on iPhone can’t play this video." : "Aleph on iPhone can’t show this \(noun)."
        case .ready, nil: nil
        }
    }
}

extension View {
    /// Shows a page's pictures full screen with the system's viewer, Quick Look:
    /// pinch to zoom, swipe down to close, and swipe across to the page's other
    /// pictures. `urls` are the page's pictures in its order; one a tap shows that
    /// isn't among them, a PDF for one, shows alone. A kept page shows in its own
    /// viewer (`KeptPageViewer`). `urls` is asked for only when a picture is shown, since a page with thousands of relations holds a
    /// long list the page never needs otherwise (backlog #1801).
    func picturesFullScreen(_ show: PictureShow, urls: @escaping () -> [URL]) -> some View {
        modifier(PicturesFullScreen(show: show, urls: urls))
    }
}

struct PicturesFullScreen: ViewModifier {
    @Bindable var show: PictureShow
    let urls: () -> [URL]

    /// What the viewer swipes through: the page's pictures when the one shown is among them, that one alone when it
    /// isn't, none while nothing shows, so the page's list is never worked out until a picture opens.
    static func items(shown: URL?, urls: () -> [URL]) -> [URL] {
        guard let shown else { return [] }
        let all = urls()
        return all.contains(shown) ? all : [shown]
    }

    func body(content: Content) -> some View {
        let items = Self.items(shown: show.url, urls: urls)
        content
            .environment(show)
            .quickLookPreview($show.url, in: items)
            .fullScreenCover(item: $show.page) { KeptPageViewer(page: $0) }
    }
}
