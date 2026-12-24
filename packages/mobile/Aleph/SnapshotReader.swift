import Foundation

/// A read of the snapshot, with what it cost.
nonisolated struct SnapshotReading: Sendable {
    let snapshot: GraphSnapshot
    let bytes: Int
    /// The file as it was read: a later notice reads it again only when this changed.
    let stamp: FileStamp?
    /// The wait before the read: iCloud bringing the file down, if it held it remotely.
    let downloadMs: Double
    let readMs: Double
    let decodeMs: Double
}

/// What a file's metadata says of its content, its modification date and size:
/// the Mac writes the snapshot whole, by a rename, so a new one changes both or
/// at least its date. Read without opening the file.
nonisolated struct FileStamp: Equatable, Sendable {
    let modified: Date?
    let size: Int?

    /// The file's, or nil when there is none.
    static func of(_ file: URL) -> FileStamp? {
        guard let values = try? file.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey]) else { return nil }
        return FileStamp(modified: values.contentModificationDate, size: values.fileSize)
    }
}

/// Why the snapshot wasn't read. `detail` is for the log and Diagnostics; the
/// words a person reads are `ReadWords`'.
nonisolated enum SnapshotError: Error, Equatable {
    /// The folder holds none.
    case missing
    /// The file is there and couldn't be read: iCloud, permissions, the disk.
    case unreadable(String)
    /// Its contents aren't a snapshot the phone reads: cut short, or a required key missing.
    case undecodable(String)
    /// Written by a Mac that knows a newer format than the phone.
    case newer(version: Int)

    var detail: String {
        switch self {
        case .missing: "no \(snapshotPath)"
        case .unreadable(let why): "unreadable: \(why)"
        case .undecodable(let why): "undecodable: \(why)"
        case .newer(let version): "version \(version), the phone reads \(GraphSnapshot.knownVersion)"
        }
    }
}

nonisolated enum SnapshotReader {
    static func url(in folder: URL) -> URL {
        folder.appending(path: snapshotPath, directoryHint: .notDirectory)
    }

    static func stoppedURL(in folder: URL) -> URL {
        folder.appending(path: snapshotStoppedPath, directoryHint: .notDirectory)
    }

    /// The desktop's marker that it writes no snapshot (EA15b part 13), or
    /// nil: none, one that can't be read, or one of a version the phone
    /// doesn't know. A few bytes, read coordinated.
    @concurrent static func stopped(folder: URL) async -> SnapshotStopped? {
        var data: Data?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(readingItemAt: stoppedURL(in: folder), options: [], error: &coordinationError) { url in
            data = try? Data(contentsOf: url, options: .uncached)
        }
        guard coordinationError == nil, let data else { return nil }
        guard let marker = try? JSONDecoder().decode(SnapshotStopped.self, from: data), marker.version == GraphSnapshot.knownVersion else { return nil }
        return marker
    }

    /// The snapshot's download state as iCloud reports it, or nil for a file iCloud doesn't hold.
    static func downloadState(in folder: URL) -> DownloadState? {
        let values = try? url(in: folder).resourceValues(forKeys: [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey])
        guard values?.isUbiquitousItem == true, let status = values?.ubiquitousItemDownloadingStatus else { return nil }
        return status == .notDownloaded ? .notDownloaded : .downloaded
    }

    /// Reads and decodes the snapshot off the main actor. The coordinated
    /// read waits for iCloud to download a file it holds remotely. The file
    /// is mapped: its bytes stay the file's pages, which the system drops
    /// under pressure, and the app's own memory holds only what is decoded.
    @concurrent static func read(folder: URL) async throws(SnapshotError) -> SnapshotReading {
        let file = url(in: folder)
        let clock = ContinuousClock()
        let start = clock.now
        var opened: ContinuousClock.Instant?
        var data: Data?
        var stamp: FileStamp?
        var readError: Error?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(readingItemAt: file, options: [], error: &coordinationError) { url in
            opened = clock.now
            // The stamp of the bytes read: no coordinated writer runs inside this block.
            stamp = FileStamp.of(url)
            do { data = try Data(contentsOf: url, options: .alwaysMapped) } catch { readError = error }
        }
        let read = clock.now
        if let error = coordinationError ?? (readError as NSError?) {
            if error.domain == NSCocoaErrorDomain, error.code == NSFileReadNoSuchFileError || error.code == NSFileNoSuchFileError {
                throw .missing
            }
            throw .unreadable("\(error.domain) \(error.code): \(error.localizedDescription)")
        }
        guard let data, let opened else { throw .missing }
        let snapshot: GraphSnapshot
        do {
            // Each id held once (`Interner`): its copies share it.
            let decoder = JSONDecoder()
            decoder.userInfo[.interner] = Interner()
            snapshot = try decoder.decode(GraphSnapshot.self, from: data)
        } catch let error as SnapshotError {
            throw error
        } catch {
            throw .undecodable(String(describing: error))
        }
        let decoded = clock.now
        return SnapshotReading(
            snapshot: snapshot,
            bytes: data.count,
            stamp: stamp,
            downloadMs: (opened - start).ms,
            readMs: (read - opened).ms,
            decodeMs: (decoded - read).ms
        )
    }
}

nonisolated extension Duration {
    var ms: Double {
        let (s, atto) = components
        return Double(s) * 1000 + Double(atto) / 1e15
    }
}
