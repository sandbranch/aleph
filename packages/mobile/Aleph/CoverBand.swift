import SwiftUI

/// A node page's cover: its picture across the top, as wide as the screen, 160
/// points tall, cropped to the place the desktop kept for it
/// (docs/plans/page-icons-and-covers.md, "The phone"). Nothing shows while the
/// picture is not in the folder yet, or kept online only: the page opens as it
/// would with no cover.
struct CoverBand: View {
    let id: String
    let path: String

    @Environment(Graph.self) private var graph
    @Environment(\.displayScale) private var scale
    @State private var image: UIImage?
    /// The picture's vertical place, 0 (its top) to 100 (its bottom), the desktop's Reposition.
    @State private var place = 50.0

    static let height: CGFloat = 160

    var body: some View {
        GeometryReader { geo in
            if let image {
                let shown = Cover.shownHeight(of: image.size, width: geo.size.width, band: Self.height)
                Image(uiImage: image)
                    .resizable()
                    .frame(width: geo.size.width, height: shown)
                    .offset(y: -(shown - Self.height) * place / 100)
                    .frame(width: geo.size.width, height: Self.height, alignment: .top)
                    .clipped()
                    .accessibilityHidden(true)
                    .transition(.opacity)
            }
        }
        .frame(height: image == nil ? 0 : Self.height)
        .task(id: "\(id)\(path)\(graph.readAt?.timeIntervalSince1970 ?? 0)") {
            guard let folder = graph.workspace else { return }
            let width = UIScreen.main.bounds.width * scale
            place = await Cover.place(of: id, path, in: folder)
            image = await Cover.load(path, in: folder, pixels: width)
        }
    }
}

nonisolated enum Cover {
    /// The picture at `path` in the folder, drawn small enough for a band `pixels` across,
    /// by the loader a row's pictures use (`PictureLoader`); nil when the path leaves the
    /// folder, or the file is missing or no picture.
    static func load(_ path: String, in folder: URL, pixels: CGFloat) async -> UIImage? {
        guard let url = fileURL(path, in: folder) else { return nil }
        return await PictureLoader.shared.image(url, pixels: Int(max(pixels, 1).rounded(.up)))
    }

    /// How tall the picture draws at `width`: its own proportions, at least the band.
    static func shownHeight(of size: CGSize, width: CGFloat, band: CGFloat) -> CGFloat {
        guard size.width > 0 else { return band }
        return max(band, width * size.height / size.width)
    }

    /// The place the desktop kept for the cover, `.aleph/cover-positions.json`
    /// (`{ "<block id>": { "assets/<file>": 0 to 100 } }`); 50 with none, or a file it can't read.
    static func place(of id: String, _ path: String, in folder: URL) async -> Double {
        await Task.detached {
            guard let data = try? Data(contentsOf: folder.appending(path: ".aleph/cover-positions.json")),
                  let all = try? JSONDecoder().decode([String: [String: Double]].self, from: data),
                  let y = all[id]?[path] else { return 50 }
            return min(100, max(0, y))
        }.value
    }

    /// The file a cover's path names, inside the folder alone: the snapshot is a file anyone can edit.
    static func fileURL(_ path: String, in folder: URL) -> URL? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.first == "assets", parts.count > 1, !parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) else { return nil }
        return folder.appending(path: path)
    }
}
