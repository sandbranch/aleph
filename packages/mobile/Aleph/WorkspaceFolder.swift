import Foundation
import Observation

/// The workspace folder picked in Files. The app keeps a bookmark to it, the
/// phone's own state that never reaches the workspace, and holds the
/// folder's access open for its life.
@Observable
final class WorkspaceFolder {
    private static let bookmarkKey = "workspaceFolder"

    private(set) var url: URL?
    /// Why the folder can't be opened, in one line.
    private(set) var failure: String?

    init() {
        #if DEBUG || ALEPH_PROBE
        // `-AlephFolder <path>` opens a folder on the Mac's disk, to check pages in the simulator.
        if let path = UserDefaults.standard.string(forKey: "AlephFolder") {
            url = URL(fileURLWithPath: path)
            return
        }
        #endif
        restore()
    }

    /// The folder the picker gave.
    func choose(_ picked: URL) {
        url?.stopAccessingSecurityScopedResource()
        url = nil
        guard picked.startAccessingSecurityScopedResource() else {
            failure = "Aleph can't open \(picked.lastPathComponent)."
            return
        }
        do {
            let bookmark = try picked.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
            UserDefaults.standard.set(bookmark, forKey: Self.bookmarkKey)
            failure = nil
        } catch {
            failure = "Aleph will ask for \(picked.lastPathComponent) again next time: \(error.localizedDescription)"
        }
        url = picked
    }

    private func restore() {
        guard let bookmark = UserDefaults.standard.data(forKey: Self.bookmarkKey) else { return }
        do {
            var stale = false
            let resolved = try URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
            guard resolved.startAccessingSecurityScopedResource() else {
                failure = "Aleph can't open \(resolved.lastPathComponent). Choose it again."
                return
            }
            if stale, let fresh = try? resolved.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
                UserDefaults.standard.set(fresh, forKey: Self.bookmarkKey)
                log("bookmark stale, made again")
            }
            url = resolved
        } catch {
            failure = "The workspace folder is gone. Choose it again."
        }
    }
}

/// One line on stdout, which `devicectl … --console` streams to the Mac.
nonisolated func log(_ line: String) {
    print("[aleph] \(line)")
}
