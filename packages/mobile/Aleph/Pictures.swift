import SwiftUI
import ImageIO
import Synchronization

// A picture a row holds, drawn under its text as the Mac draws an image's
// figure (docs/plans/attachments.md, backlog #1771): its own size, a pixel to
// a point, made smaller to fit the column and the Mac's cap on its height,
// with the Mac's corner. The bytes stay in the workspace's `assets/`; the
// snapshot names each file by its path in a `file` run.

nonisolated enum Picture {
    /// The files the phone draws as a picture: the Mac's (`IMAGE_EXTENSIONS`,
    /// `packages/shared/src/types/assets.ts`), with HEIF beside HEIC, less SVG,
    /// which iOS can't draw from a file. Any other file keeps its name alone.
    static let extensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "avif"]

    /// The Mac's cap on a figure's height, `--attachment-preview-max-height`.
    static let maxHeight: CGFloat = 280
    /// The Mac's floor on a figure's width, which keeps a tiny picture tappable.
    static let minWidth: CGFloat = 96
    /// The Mac's corner on a figure, `--radius-sm`, a squircle.
    static let corner: CGFloat = 11

    static func isPicture(_ path: String) -> Bool {
        let name = path.split(separator: "/").last ?? ""
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return false }
        return extensions.contains(name[name.index(after: dot)...].lowercased())
    }

    /// The pictures a row's text holds, in its order, each once.
    static func paths(of node: SnapshotNode) -> [String] {
        var seen = Set<String>()
        return (node.runs ?? []).compactMap { run in
            guard case .file(let path) = run.kind, isPicture(path), seen.insert(path).inserted else { return nil }
            return path
        }
    }

    /// The size a picture of `pixels` draws at under a row whose text column is
    /// `column` points wide: a pixel to a point, as the Mac's figure draws a
    /// picture at its own size, then made smaller, its proportions kept, until it
    /// fits the column and the cap. A narrow one grows to the floor, as the Mac's
    /// does, while it stays inside both. Zero for a size it can't read.
    static func shownSize(of pixels: CGSize, column: CGFloat) -> CGSize {
        guard pixels.width > 0, pixels.height > 0, column > 0 else { return .zero }
        let fits = min(column / pixels.width, maxHeight / pixels.height)
        var scale = min(1, fits)
        if pixels.width * scale < minWidth { scale = min(minWidth / pixels.width, fits) }
        return CGSize(width: pixels.width * scale, height: pixels.height * scale)
    }

    /// The pixels a picture is decoded at, along its longer side: the size it
    /// draws at on a screen of `scale` pixels a point, and never more than its own.
    static func decodedPixels(shown: CGSize, scale: CGFloat, of pixels: CGSize) -> Int {
        guard shown.width > 0, shown.height > 0 else { return 0 }
        let side = (max(shown.width, shown.height) * scale).rounded(.up)
        return Int(min(side, max(pixels.width, pixels.height)))
    }
}

/// Reads the pictures from the workspace folder off the main thread: each one's
/// size from its header, and its drawing at the size it shows, decoded there so
/// the main thread only draws it. Both are kept while memory allows, so a row
/// scrolled back into view draws at once. A cover's band loads through it too,
/// and `FigureLoader` keeps a video's poster and a PDF's first page in its cache.
nonisolated final class PictureLoader: Sendable {
    static let shared = PictureLoader()

    /// Where a picture stands: its size in pixels, as it shows upright, or why it can't be read now.
    enum Found: Sendable, Equatable {
        case ready(CGSize)
        /// iCloud keeps it online only; it is downloading it.
        case downloading
        /// The folder has no file by its name.
        case missing
        /// The file is there and isn't a picture iOS can read.
        case unreadable

        var size: CGSize? {
            if case .ready(let size) = self { size } else { nil }
        }
    }

    /// A picture's drawing and the pixels along its longer side it was decoded at.
    final class Drawn: Sendable {
        let image: UIImage
        let pixels: Int

        init(image: UIImage, pixels: Int) {
            self.image = image
            self.pixels = pixels
        }
    }

    private let sizes = Mutex<[URL: CGSize]>([:])
    /// NSCache takes and gives from any thread (its documentation), though the SDK doesn't mark it Sendable.
    nonisolated(unsafe) private let drawings: NSCache<NSURL, Drawn> = {
        let cache = NSCache<NSURL, Drawn>()
        // About thirty pictures the width of the phone; the system empties it sooner when memory runs short.
        cache.totalCostLimit = 96 << 20
        return cache
    }()

    /// The size read before, with no wait.
    func size(of url: URL) -> CGSize? {
        sizes.withLock { $0[url] }
    }

    /// The drawing made before, at whatever size, with no wait: a picture's by its
    /// file, a video's poster or a PDF's first page by `Figure.cacheKey`.
    func drawn(_ url: URL) -> Drawn? {
        drawings.object(forKey: url as NSURL)
    }

    /// Keeps a size another figure read, a video's or a PDF's first page's, by its file.
    func remember(_ size: CGSize, of url: URL) {
        sizes.withLock { $0[url] = size }
    }

    /// Keeps a drawing another figure made, a video's poster or a PDF's first page,
    /// by its key (`Figure.cacheKey`), in the cache the pictures share.
    func keep(_ image: UIImage, pixels: Int, as key: URL, cost: Int) {
        drawings.setObject(Drawn(image: image, pixels: pixels), forKey: key as NSURL, cost: cost)
    }

    /// Where a file in the folder stands before anything reads it: iCloud is
    /// downloading it, or it is missing; nil when it is there to read. A file iCloud
    /// keeps online only is asked for here. Every figure asks this first.
    static func fileState(_ url: URL) -> Found? {
        // A fresh URL each time: one keeps the resource values it read first.
        let file = URL(filePath: url.path(percentEncoded: false))
        let values = try? file.resourceValues(forKeys: [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey])
        if values?.isUbiquitousItem == true, values?.ubiquitousItemDownloadingStatus == .notDownloaded {
            try? FileManager.default.startDownloadingUbiquitousItem(at: file)
            return .downloading
        }
        guard FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) else { return .missing }
        return nil
    }

    /// The picture's size from its header, a few kilobytes read; or why it can't
    /// be read now. A file iCloud keeps online only is asked for here.
    @concurrent func find(_ url: URL) async -> Found {
        if let size = size(of: url) { return .ready(size) }
        if let state = Self.fileState(url) { return state }
        let file = URL(filePath: url.path(percentEncoded: false))
        guard let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
              width > 0, height > 0
        else { return .unreadable }
        // Orientations 5 to 8 turn the picture a quarter: it shows with its sides swapped.
        let turned = ((properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1) >= 5
        let size = turned ? CGSize(width: height, height: width) : CGSize(width: width, height: height)
        sizes.withLock { $0[url] = size }
        return .ready(size)
    }

    /// The picture's size or why it has none, as `find` reads it, told to `seen` each time: while iCloud
    /// downloads it, it is asked again each second until the view waiting for it goes away.
    @MainActor func follow(_ url: URL, seen: (Found) -> Void) async {
        var now = await find(url)
        while now == .downloading {
            seen(now)
            try? await Task.sleep(for: .seconds(1))
            if Task.isCancelled { return }
            now = await find(url)
        }
        seen(now)
    }

    /// The picture drawn `pixels` along its longer side, upright, a GIF's first
    /// frame. A drawing made before at that size or larger serves. Nil for a file
    /// it can't read, or when the row went out of view before the work began.
    @concurrent func image(_ url: URL, pixels: Int) async -> UIImage? {
        if let kept = drawn(url), kept.pixels >= pixels { return kept.image }
        guard !Task.isCancelled, pixels > 0,
              let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
        else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            // Decoded here, so drawing it costs the main thread nothing.
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let image = UIImage(cgImage: cg)
        drawings.setObject(Drawn(image: image, pixels: pixels), forKey: url as NSURL, cost: cg.bytesPerRow * cg.height)
        return image
    }
}
