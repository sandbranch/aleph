import SwiftUI

/// What iCloud says about the snapshot while the first read waits.
enum DownloadState: Equatable {
    case notDownloaded
    case downloaded
}

/// The words of the first read (docs/plans/ea15d-waiting-screens.md, 4.5). The
/// person never reads the file's name, only what is happening to their notes.
enum OpeningWords {
    static func title(_ name: String) -> String { "Opening \(name)…" }

    /// `nil` is a folder iCloud doesn't hold: the phone is only reading.
    static func line(for state: DownloadState?) -> String {
        state == .notDownloaded ? "iCloud is still downloading your notes…" : "Reading your notes…"
    }

    /// The bar's fill, or nil while iCloud has reported nothing usable.
    static func fraction(_ percent: Double?) -> Double? {
        guard let percent, percent.isFinite else { return nil }
        return min(max(percent / 100, 0), 1)
    }

    /// The first read's hold, in seconds, from `-AlephOpenPause <ms>` (debug builds only).
    static func debugPause() -> Duration? {
        #if DEBUG
        let ms = UserDefaults.standard.integer(forKey: "AlephOpenPause")
        return ms > 0 ? .milliseconds(ms) : nil
        #else
        return nil
        #endif
    }
}

/// Follows how much of one file iCloud has downloaded, through `NSMetadataQuery`.
/// It reports nothing for a file outside iCloud's containers, and the opening
/// state then shows its words alone.
@MainActor
final class DownloadProgress {
    private let query = NSMetadataQuery()
    private var observers: [NSObjectProtocol] = []

    func start(file: URL, onChange: @escaping (Double?) -> Void) {
        query.searchScopes = [file]
        query.predicate = NSPredicate(format: "%K == %@", NSMetadataItemFSNameKey, file.lastPathComponent)
        let report: (Notification) -> Void = { [weak self] _ in
            guard let self else { return }
            self.query.disableUpdates()
            let item = self.query.results.first as? NSMetadataItem
            let percent = item?.value(forAttribute: NSMetadataUbiquitousItemPercentDownloadedKey) as? Double
            self.query.enableUpdates()
            onChange(percent)
        }
        for name in [NSNotification.Name.NSMetadataQueryDidFinishGathering, .NSMetadataQueryDidUpdate] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: query, queue: .main, using: report))
        }
        query.start()
    }

    func stop() {
        query.stop()
        for o in observers { NotificationCenter.default.removeObserver(o) }
        observers = []
    }
}

/// The first read's card: nothing for 0.3 s, then the title and one line, and a
/// bar only when iCloud reports a percentage. No Cancel and no time left.
struct OpeningView: View {
    let name: String
    let state: DownloadState?
    let percent: Double?
    @State private var shown = false

    var body: some View {
        VStack(spacing: 12) {
            Text(OpeningWords.title(name)).font(.headline).multilineTextAlignment(.center)
            if let fraction = OpeningWords.fraction(percent) {
                ProgressView(value: fraction).frame(maxWidth: 220)
            } else {
                ProgressView()
            }
            Text(OpeningWords.line(for: state)).font(.subheadline).foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(24)
        .opacity(shown ? 1 : 0)
        .task {
            try? await Task.sleep(for: .milliseconds(300))
            withAnimation(.easeOut(duration: 0.25)) { shown = true }
        }
    }
}
