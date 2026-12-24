import SwiftUI
import AVFoundation
import PDFKit
import Synchronization

// The files a row holds that the phone draws under its text, as the Mac draws
// its figures (docs/plans/media-figures.md, backlog #1771): a picture, a
// video as its poster, a PDF as its first page, and a kept page's local copy
// (docs/plans/keep-page.md) as a card. The bytes stay in the workspace's `assets/`; the
// snapshot names each file by its path in a `file` run.

nonisolated enum Figure {
    /// What a file under a row draws as.
    enum Kind: Sendable, Equatable {
        case picture
        case video
        case pdf
        /// A kept page's local copy: the page as one HTML file, kept by the Mac's Keep page.
        case page

        /// The word a line about the file names it by.
        var noun: String {
            switch self {
            case .picture: "picture"
            case .video: "video"
            case .pdf: "PDF"
            case .page: "kept page"
            }
        }
    }

    /// A file a row's text holds that draws under it.
    struct Item: Hashable, Sendable {
        let path: String
        let kind: Kind
        /// The name the text gives it: a kept page's title, as the Mac labels its copy.
        let label: String
    }

    /// The Mac's videos (`VIDEO_EXTENSIONS`, `packages/shared/src/types/assets.ts`).
    /// iOS plays MP4, M4V and QuickTime; a WebM or an Ogg video says it can't.
    static let videoExtensions: Set<String> = ["mp4", "m4v", "mov", "webm", "ogv"]

    /// A kept page's local copy, the one HTML file Keep page writes into `assets/`.
    static let pageExtensions: Set<String> = ["html", "htm"]

    /// The Mac's widths for a figure before it is resized (`outliner.css`, MD1): a video's and a PDF's.
    static let videoWidth: CGFloat = 480
    static let pdfWidth: CGFloat = 420

    /// The file's extension, in lower case: what follows the last dot of its name,
    /// when the name has more than a dot.
    static func fileExtension(of path: String) -> String? {
        let name = path.split(separator: "/").last ?? ""
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return nil }
        return name[name.index(after: dot)...].lowercased()
    }

    /// What the file draws as under its row; nil for a file that keeps its name alone.
    static func kind(of path: String) -> Kind? {
        guard let ext = fileExtension(of: path) else { return nil }
        if Picture.extensions.contains(ext) { return .picture }
        if videoExtensions.contains(ext) { return .video }
        if ext == "pdf" { return .pdf }
        if pageExtensions.contains(ext) { return .page }
        return nil
    }

    /// The files a row's text holds that draw under it, in its order, each once.
    static func items(of node: SnapshotNode) -> [Item] {
        var seen = Set<String>()
        return (node.runs ?? []).compactMap { run in
            guard case .file(let path) = run.kind, let kind = kind(of: path), seen.insert(path).inserted else { return nil }
            return Item(path: path, kind: kind, label: run.s)
        }
    }

    /// The size a figure of `size` draws at in a column `column` points wide: a
    /// picture by `Picture.shownSize`; a video or a PDF's first page at the Mac's
    /// width, or the column's when that is narrower, its height by its proportions.
    /// A video stops at a picture's height too (backlog #1796), so a portrait one is
    /// a narrow poster, as a portrait photo is, and a tap plays it full screen.
    /// Zero for a size it can't read, and for a kept page, whose card sizes to its words.
    static func shownSize(_ kind: Kind, of size: CGSize, column: CGFloat) -> CGSize {
        switch kind {
        case .picture: Picture.shownSize(of: size, column: column)
        case .video: cappedInHeight(byWidth(min(videoWidth, column), of: size))
        case .pdf: byWidth(min(pdfWidth, column), of: size)
        case .page: .zero
        }
    }

    /// The pixels a figure's drawing is made at, along its longer side: the size it
    /// shows on a screen of `scale` pixels a point. A picture or a video's poster
    /// never takes more than its own pixels; a PDF's page is drawn from its shapes,
    /// so it takes the screen's.
    static func drawnPixels(_ kind: Kind, shown: CGSize, scale: CGFloat, of size: CGSize) -> Int {
        switch kind {
        case .picture, .video:
            return Picture.decodedPixels(shown: shown, scale: scale, of: size)
        case .pdf:
            guard shown.width > 0, shown.height > 0 else { return 0 }
            return Int((max(shown.width, shown.height) * scale).rounded(.up))
        case .page:
            return 0
        }
    }

    /// A size made smaller, its proportions kept, until it is no taller than a picture's cap.
    private static func cappedInHeight(_ size: CGSize) -> CGSize {
        guard size.height > Picture.maxHeight else { return size }
        return CGSize(width: size.width * Picture.maxHeight / size.height, height: Picture.maxHeight)
    }

    private static func byWidth(_ width: CGFloat, of size: CGSize) -> CGSize {
        guard size.width > 0, size.height > 0, width > 0 else { return .zero }
        return CGSize(width: width, height: width * size.height / size.width)
    }

    /// The key a figure's drawing is kept by in the pictures' cache: a picture's
    /// file itself, a video's poster its file with `#poster`, and a PDF's first page
    /// its file with `#page-1`, so the cache says what each drawing is and a file's
    /// own name is kept whole. A kept page's card draws nothing to keep.
    static func cacheKey(_ url: URL, _ kind: Kind) -> URL {
        switch kind {
        case .picture, .page: return url
        case .video: return url.withFragment("poster")
        case .pdf: return url.withFragment("page-1")
        }
    }

    /// A video's length as a player shows it: `0:12`, `4:05`, `1:02:05`. Nil for a length it can't read.
    static func duration(_ seconds: Double) -> String? {
        guard seconds.isFinite, seconds >= 0 else { return nil }
        let whole = Int(seconds.rounded())
        let (h, m, s) = (whole / 3600, whole / 60 % 60, whole % 60)
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }
}

/// A kept page's local copy (docs/plans/keep-page.md): what its card reads from
/// the file's first bytes, and the words it shows.
nonisolated enum KeptPage {
    /// How much of the copy's start is read for its address. The Mac writes the
    /// `<base>` second in the head, after the copy's policy, so a few hundred bytes hold it.
    static let headBytes = 16 << 10

    /// The address the copy was kept from: the web address the Mac's Keep page
    /// writes in the copy's `<base>`. Nil when it names none, or one that isn't on the web.
    static func address(inHead head: String) -> String? {
        let base = /<base\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')/.ignoresCase()
        guard let match = head.firstMatch(of: base),
              let raw = match.output.1 ?? match.output.2 else { return nil }
        // An attribute's value as the Mac's DOM wrote it: its marks spelled as entities.
        let value = String(raw)
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&amp;", with: "&")
        return RowText.site(of: value) == nil ? nil : value
    }

    /// The line under the card's title: the site it was kept from, when the copy names it, then what the card opens.
    static func line(site: String?) -> String {
        site.map { "\($0) · Local copy" } ?? "Local copy"
    }
}

extension URL {
    /// The URL with `fragment` after it, its path kept as it is.
    nonisolated func withFragment(_ fragment: String) -> URL {
        var parts = URLComponents(url: self, resolvingAgainstBaseURL: false)
        parts?.fragment = fragment
        return parts?.url ?? self
    }
}

/// Reads a row's videos, PDFs and kept pages off the main thread: a video's size
/// and length from its tracks, and its poster, the first frame; a PDF's first
/// page's size, and the page drawn; a kept page's address. Each drawing is made at
/// the size it shows and kept in the pictures' cache (`PictureLoader`), so a row
/// scrolled back into view draws at once.
nonisolated final class FigureLoader: Sendable {
    static let shared = FigureLoader()

    private let lengths = Mutex<[URL: Double]>([:])

    /// A video's length in seconds, read before, with no wait.
    func length(of url: URL) -> Double? {
        lengths.withLock { $0[url] }
    }

    /// A video's size as it plays upright, from its video track; or why it can't
    /// be read now. A file iOS can't play, a WebM for one, is unreadable.
    @concurrent func findVideo(_ url: URL) async -> PictureLoader.Found {
        let loader = PictureLoader.shared
        if let size = loader.size(of: url) { return .ready(size) }
        if let state = PictureLoader.fileState(url) { return state }
        let asset = AVURLAsset(url: url)
        guard (try? await asset.load(.isPlayable)) == true,
              let track = try? await asset.loadTracks(withMediaType: .video).first,
              let shape = try? await track.load(.naturalSize, .preferredTransform)
        else { return .unreadable }
        // A phone's portrait video is stored on its side, with the turn that stands it up.
        let turned = shape.0.applying(shape.1)
        let size = CGSize(width: abs(turned.width), height: abs(turned.height))
        guard size.width > 0, size.height > 0 else { return .unreadable }
        if let time = try? await asset.load(.duration), time.isNumeric {
            lengths.withLock { $0[url] = time.seconds }
        }
        loader.remember(size, of: url)
        return .ready(size)
    }

    /// A video's first frame, upright, `pixels` along its longer side, as the Mac's
    /// player shows before it plays. A poster made before at that size or larger
    /// serves. Nil for a file it can't read, or when the row went out of view first.
    @concurrent func poster(_ url: URL, pixels: Int) async -> UIImage? {
        let key = Figure.cacheKey(url, .video)
        if let kept = PictureLoader.shared.drawn(key), kept.pixels >= pixels { return kept.image }
        guard !Task.isCancelled, pixels > 0 else { return nil }
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: pixels, height: pixels)
        guard let frame = try? await generator.image(at: .zero) else { return nil }
        let image = UIImage(cgImage: frame.image)
        PictureLoader.shared.keep(image, pixels: pixels, as: key, cost: frame.image.bytesPerRow * frame.image.height)
        return image
    }

    /// A PDF's first page's size in points, as it shows upright; or why it can't be
    /// read now. A PDF locked by a password is unreadable here.
    @concurrent func findPDF(_ url: URL) async -> PictureLoader.Found {
        let loader = PictureLoader.shared
        if let size = loader.size(of: url) { return .ready(size) }
        if let state = PictureLoader.fileState(url) { return state }
        guard let document = PDFDocument(url: url), !document.isLocked, let page = document.page(at: 0) else { return .unreadable }
        let box = page.bounds(for: .cropBox).size
        // A page turned a quarter shows with its sides swapped.
        let size = page.rotation % 180 == 0 ? box : CGSize(width: box.height, height: box.width)
        guard size.width > 0, size.height > 0 else { return .unreadable }
        loader.remember(size, of: url)
        return .ready(size)
    }

    /// A PDF's first page drawn by PDFKit, `pixels` along its longer side, on paper
    /// white, as the Mac draws it in either theme. A drawing made before at that
    /// size or larger serves. Nil for a file it can't read, or when the row went out
    /// of view first.
    @concurrent func firstPage(_ url: URL, pixels: Int) async -> UIImage? {
        let key = Figure.cacheKey(url, .pdf)
        if let kept = PictureLoader.shared.drawn(key), kept.pixels >= pixels { return kept.image }
        guard !Task.isCancelled, pixels > 0, let document = PDFDocument(url: url), let page = document.page(at: 0) else { return nil }
        let side = CGFloat(pixels)
        let thumbnail = page.thumbnail(of: CGSize(width: side, height: side), for: .cropBox)
        guard thumbnail.size.width > 0, thumbnail.size.height > 0 else { return nil }
        // The thumbnail's shape, its longer side at `pixels`, drawn once more at one pixel a point on white.
        let fit = min(side / thumbnail.size.width, side / thumbnail.size.height)
        let size = CGSize(width: (thumbnail.size.width * fit).rounded(), height: (thumbnail.size.height * fit).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            thumbnail.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let cg = image.cgImage else { return nil }
        PictureLoader.shared.keep(image, pixels: pixels, as: key, cost: cg.bytesPerRow * cg.height)
        return image
    }

    private let addresses = Mutex<[URL: String]>([:])

    /// The web address a kept page's copy was kept from, read before, with no wait.
    func address(of url: URL) -> String? {
        addresses.withLock { $0[url] }
    }

    /// Whether a kept page's copy is there to open, reading the address it was kept
    /// from in its first bytes; or why it can't be opened now. A copy has no size
    /// of its own, so a ready one stands at zero.
    @concurrent func findPage(_ url: URL) async -> PictureLoader.Found {
        if let state = PictureLoader.fileState(url) { return state }
        guard let handle = try? FileHandle(forReadingFrom: url) else { return .unreadable }
        defer { try? handle.close() }
        let head = (try? handle.read(upToCount: KeptPage.headBytes)) ?? Data()
        if let address = KeptPage.address(inHead: String(decoding: head, as: UTF8.self)) {
            addresses.withLock { $0[url] = address }
        }
        return .ready(.zero)
    }
}
