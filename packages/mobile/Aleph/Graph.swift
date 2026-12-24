import Foundation
import Observation
import os
import UIKit

/// The graph the phone shows: the snapshot read from the picked folder,
/// read again on each change notice, with what the phone works out from it.
/// It keeps M1's measurements for Diagnostics: the reads' costs, the
/// notices, and the captures' round trips.
@Observable
final class Graph {
    enum State {
        case idle
        case reading(DownloadState?)
        case read
        /// The last read failed; a snapshot read before it stays, shown as stale.
        case failed(SnapshotError)
    }

    /// The snapshot's file and the desktop's marker as the last read found them.
    struct FolderStamps: Equatable {
        let snapshot: FileStamp?
        let stopped: FileStamp?
    }

    struct Notice: Identifiable {
        let id = UUID()
        let mechanism: ChangeWatch.Mechanism
        let detail: String
        let at: Date
        /// Behind the Mac's write, once a read finds the snapshot it announced.
        var lagMs: Double?
    }

    /// A capture the snapshot holds since this session wrote it.
    struct Filed: Identifiable {
        let id: String
        let content: String
        let roundTrip: TimeInterval
    }

    private(set) var state: State = .idle
    private(set) var reading: SnapshotReading?
    private(set) var derived: Derived = .empty
    /// The words of every node the search finds, built at each read (docs/plans/m5-phone-search.md): its
    /// paths at once, its words after the page shows (backlog #1812).
    private(set) var search: SearchIndex = .empty
    /// While search's words are built: the nodes done, of how many. Nil once built.
    private(set) var searchProgress: (done: Int, of: Int)?
    /// The words' build of the snapshot shown, stopped when another read takes its place.
    private var wordsBuild: Task<SearchIndex.Words?, Never>?
    /// Counts the words' builds, so a slice of a build stopped since moves no count.
    private var wordsBuilds = 0
    /// The sites' icons the snapshot carries, decoded once a read, 16 points each.
    private(set) var siteIcons: [String: UIImage] = [:]
    /// When the snapshot in `reading` reached the phone.
    private(set) var readAt: Date?
    private(set) var notices: [Notice] = []
    /// The captures in `captures/` the snapshot doesn't hold yet: written on this
    /// phone or another, waiting for the Mac to file them.
    private(set) var pending: [PhoneCapture] = []
    private(set) var filed: [Filed] = []
    /// The app's memory once the snapshot is decoded, in MB, and the most it has held since launch.
    private(set) var footprintMB: Double?
    private(set) var peakMB: Double?
    /// The snapshot's reads and decodes since the folder opened: a notice that changed neither file adds none.
    private(set) var reads = 0

    var snapshot: GraphSnapshot? { reading?.snapshot }
    /// The desktop writes no snapshot: the workspace grew past what the phone
    /// reads (EA15b part 13). The snapshot read last stays.
    private(set) var stopped: SnapshotStopped?

    private var folder: URL?
    /// The workspace folder, for the files a page draws from it (a cover).
    var workspace: URL? { folder }
    private var watch: ChangeWatch?
    private var busy = false
    private var again = false
    private var forceAgain = false
    /// The files a read settled: a notice that finds them as they were reads nothing (backlog #1808).
    /// Nil after a read the disk or iCloud refused, so the next notice tries again.
    private var seen: FolderStamps?

    func open(_ folder: URL) async {
        self.folder = folder
        reading = nil
        derived = .empty
        stopSearch()
        seen = nil
        reads = 0
        let watch = ChangeWatch { [weak self] mechanism, detail in
            self?.notice(mechanism, detail)
        }
        watch.start(folder: folder)
        self.watch = watch
        log("opened \(folder.lastPathComponent)")
        await refresh()
    }

    func foreground() {
        watch?.foreground()
    }

    private func notice(_ mechanism: ChangeWatch.Mechanism, _ detail: String) {
        log("notice \(mechanism.rawValue) \(detail)")
        notices.insert(Notice(mechanism: mechanism, detail: detail, at: .now), at: 0)
        if notices.count > 200 { notices.removeLast() }
        Task { await refresh() }
    }

    /// Reads the snapshot, once at a time: a notice during a read reads again after it.
    /// A notice reads only when the snapshot's file or the desktop's marker changed;
    /// `force`, a person asking (Try Again, a pull), reads whatever the files say.
    func refresh(force: Bool = false) async {
        guard let folder else { return }
        if busy {
            again = true
            forceAgain = forceAgain || force
            return
        }
        busy = true
        defer { busy = false }
        var force = force
        repeat {
            again = false
            await readOnce(folder, force: force)
            force = forceAgain
            forceAgain = false
        } while again
    }

    private func readOnce(_ folder: URL, force: Bool) async {
        // Two looks at the files' metadata: a change elsewhere in `.aleph/`, History's files
        // among them, finds both as they were and reads nothing.
        let stamps = FolderStamps(
            snapshot: FileStamp.of(SnapshotReader.url(in: folder)),
            stopped: FileStamp.of(SnapshotReader.stoppedURL(in: folder))
        )
        if !force, stamps == seen { return }
        if force || seen == nil || stamps.stopped != seen?.stopped {
            stopped = await SnapshotReader.stopped(folder: folder)
        }
        if !force, let seen, stamps.snapshot == seen.snapshot {
            // The marker alone changed.
            self.seen = stamps
            return
        }
        // Every way out of the read stops iCloud's watcher, the early returns too.
        defer { stopWatchingDownload() }
        if reading != nil, Self.releasesFirst(bytes: stamps.snapshot?.size, available: Self.headroom()) {
            // Too little room to hold the workspace shown beside the read: it goes first,
            // and the opening screen shows until the new one is read.
            log("too little memory to keep the workspace shown during the read: released it first")
            reading = nil
            derived = .empty
            stopSearch()
            siteIcons = [:]
        }
        if reading == nil {
            state = .reading(SnapshotReader.downloadState(in: folder))
            watchDownload(of: SnapshotReader.url(in: folder))
            // `-AlephOpenPause <ms>` holds the first read, to see the opening state.
            if let pause = OpeningWords.debugPause() { try? await Task.sleep(for: pause) }
        }
        do {
            reads += 1
            let next = try await SnapshotReader.read(folder: folder)
            seen = FolderStamps(snapshot: next.stamp, stopped: stamps.stopped)
            let now = Date.now
            guard next.snapshot.writtenAt != reading?.snapshot.writtenAt else {
                state = .read
                return
            }
            let written = Date(timeIntervalSince1970: next.snapshot.writtenAt / 1000)
            let decoded = memoryFootprint()
            log(String(
                format: "snapshot written %@, %.0f ms ago; %d bytes; download %.0f ms, read %.0f ms, decode %.0f ms; %d nodes; memory %.0f MB, at most %.0f MB",
                written.formatted(date: .omitted, time: .standard),
                now.timeIntervalSince(written) * 1000,
                next.bytes, next.downloadMs, next.readMs, next.decodeMs, next.snapshot.nodes.count,
                decoded?.now ?? 0, decoded?.peak ?? 0
            ))
            for i in notices.indices where notices[i].lagMs == nil && notices[i].at >= written {
                notices[i].lagMs = notices[i].at.timeIntervalSince(written) * 1000
            }
            LaunchClock.mark("snapshot decoded")
            // The words of the snapshot shown stop building: this one's take their place. Its paths stay until then.
            stopBuildingSearch()
            let derived = await Derived.of(next.snapshot)
            LaunchClock.mark("Derived done")
            // A read after one search answers for: the new words are built before the page changes, so search keeps
            // answering, and the page and its search change together. A first read shows the page at once.
            var words: SearchIndex.Words?
            let started = ContinuousClock.now
            if search.answers { words = await derived.paths.buildWords { _ in } }
            let listed = await CaptureWriter.pending(folder: folder)
            reading = next
            self.derived = derived
            siteIcons = RowText.icons(of: next.snapshot)
            readAt = now
            let memory = memoryFootprint()
            footprintMB = memory?.now
            peakMB = memory?.peak
            if let memory { log(String(format: "memory %.0f MB, at most %.0f MB since launch", memory.now, memory.peak)) }
            settle(listed, in: next.snapshot, at: now)
            if let words {
                searchBuilt(derived.paths.with(words: words), since: started)
            } else {
                // The page shows now, its paths with it; search answers once its words are built.
                buildSearch(derived.paths)
            }
            state = .read
        } catch {
            // The detail goes to the log; the page shows `ReadWords`' sentence.
            log("read failed: \(error.detail)")
            if case .unreadable = error {
                seen = nil
            } else {
                // The same broken or newer file isn't read again until it changes.
                seen = stamps
            }
            // No snapshot and the desktop's marker: the workspace grew past what the phone reads before it read one.
            if stopped != nil, reading == nil, error == .missing {
                state = .read
                return
            }
            state = .failed(error)
        }
    }

    /// Builds search's words off the main thread, in slices side by side, while the page shows: `search` holds
    /// the paths meanwhile, and a page's Unlinked mentions wait for the words (backlog #1812).
    private func buildSearch(_ paths: SearchIndex) {
        let total = paths.entryCount
        searchProgress = (0, total)
        wordsBuilds += 1
        let number = wordsBuilds
        let started = ContinuousClock.now
        let build = Task { [weak self] in
            await paths.buildWords { done in
                Task { @MainActor in self?.searchMoved(to: done, of: total, build: number) }
            }
        }
        wordsBuild = build
        search = paths.with(words: nil, building: build)
        Task { [weak self] in
            let words = await build.value
            guard let self, wordsBuild == build, let words else { return }
            searchBuilt(paths.with(words: words), since: started)
        }
    }

    /// Search answers, its words built since `started`.
    private func searchBuilt(_ index: SearchIndex, since started: ContinuousClock.Instant) {
        search = index
        searchProgress = nil
        wordsBuild = nil
        log(String(format: "search index %.0f ms, %d nodes, %d words", (ContinuousClock.now - started).ms, index.entryCount, index.vocabCount))
        LaunchClock.mark("search ready")
        let memory = memoryFootprint()
        footprintMB = memory?.now
        peakMB = memory?.peak
    }

    /// A slice of the words built: the count moves, while the build is the one of the snapshot shown.
    private func searchMoved(to done: Int, of total: Int, build number: Int) {
        guard wordsBuild != nil, number == wordsBuilds else { return }
        searchProgress = (done, total)
    }

    /// Stops the words' build, the search shown kept until the next takes its place.
    private func stopBuildingSearch() {
        wordsBuild?.cancel()
        wordsBuild = nil
        searchProgress = nil
    }

    /// Stops the words' build and lets search go.
    private func stopSearch() {
        stopBuildingSearch()
        search = .empty
    }

    /// A read's peak, the file's bytes times this: 1,317 MB for a file of 211 MB (400,000
    /// nodes) and 341 MB for 52 MB (100,000), measured on the simulator on 2026-12-23,
    /// with a margin. The decoded snapshot holds about four times the file, and the
    /// decoder as much again while it works (backlog #1808).
    nonisolated static let readPeakPerByte = 7.0

    /// The snapshot shown goes before the read when the phone can't hold both: the
    /// memory left before iOS ends the app (`available`, 0 where it sets no limit, as
    /// in the simulator) is less than the read's peak.
    nonisolated static func releasesFirst(bytes: Int?, available: Int) -> Bool {
        guard let bytes, available > 0 else { return false }
        return Double(available) < Double(bytes) * readPeakPerByte
    }

    /// The memory left before iOS ends the app; `-AlephHeadroom <MB>` stands in for it (debug builds only).
    private static func headroom() -> Int {
        #if DEBUG
        let mb = UserDefaults.standard.integer(forKey: "AlephHeadroom")
        if mb > 0 { return mb * 1_048_576 }
        #endif
        return os_proc_available_memory()
    }

    /// Why the workspace shown may be out of date at `now`, or nil: none is shown, or it's current.
    func staleness(at now: Date) -> Staleness? {
        guard let snapshot else { return nil }
        return Staleness.of(snapshot, failure: { if case .failed(let e) = state { e } else { nil } }(), stopped: stopped, at: now)
    }

    /// iCloud's percentage of the snapshot downloaded, while the first read waits.
    private(set) var downloadPercent: Double?
    private var download: DownloadProgress?

    private func watchDownload(of file: URL) {
        download?.stop()
        downloadPercent = nil
        let progress = DownloadProgress()
        progress.start(file: file) { [weak self] percent in self?.downloadPercent = percent }
        download = progress
    }

    private func stopWatchingDownload() {
        download?.stop()
        download = nil
    }

    /// Writes a capture for the Mac to file: nil once written, or why not.
    func capture(_ capture: PhoneCapture) async -> String? {
        guard let folder else { return "No workspace folder." }
        do {
            try await CaptureWriter.write(capture, folder: folder)
            pending.append(capture)
            log("capture \(capture.draft.id) written for \(capture.day)")
            return nil
        } catch {
            log("capture failed: \(error.localizedDescription)")
            return error.localizedDescription
        }
    }

    /// The pending captures of a day, `2026-10-21`, in the order made.
    func pending(on day: String) -> [PhoneCapture] {
        pending.filter { $0.day == day }
    }

    /// Pending: the captures in the folder and the ones this session wrote,
    /// less those the snapshot holds, each of those a round trip.
    private func settle(_ listed: [PhoneCapture], in snapshot: GraphSnapshot, at now: Date) {
        var byId: [String: PhoneCapture] = [:]
        for c in pending + listed { byId[c.draft.id] = c }
        for c in pending where snapshot.nodes[c.draft.id] != nil {
            let trip = now.timeIntervalSince1970 - c.draft.createdAt / 1000
            filed.insert(Filed(id: c.draft.id, content: c.draft.content, roundTrip: trip), at: 0)
            log(String(format: "capture %@ filed, round trip %.1f s", c.draft.id, trip))
        }
        pending = byId.values
            .filter { snapshot.nodes[$0.draft.id] == nil }
            .sorted { $0.draft.createdAt < $1.draft.createdAt }
    }
}

/// The app's physical footprint, as Xcode's memory gauge shows it, and the most it has been since launch, in MB.
/// The footprint is what iOS weighs when it ends an app for its memory.
nonisolated func memoryFootprint() -> (now: Double, peak: Double)? {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
    }
    guard result == KERN_SUCCESS else { return nil }
    return (Double(info.phys_footprint) / 1_048_576, Double(info.ledger_phys_footprint_peak) / 1_048_576)
}
