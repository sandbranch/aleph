import Foundation

/// Why the workspace a page shows may be out of date (backlog #1808).
enum Staleness: Equatable {
    /// A later read failed, and the snapshot read before it stays.
    case failed(SnapshotError)
    /// The desktop stopped writing: the workspace grew past what the phone reads.
    case stopped(limit: Int)
    /// Nothing new has reached the phone for `after`.
    case old

    /// A day. The Mac writes the snapshot within seconds of each save, so a copy a
    /// day old means a day in which no save reached this iPhone: Aleph on the Mac
    /// went unused, or iCloud hasn't brought its changes. A shorter wait would show
    /// the line after every quiet evening; the sidebar's footer gives the time anyway.
    static let after: TimeInterval = 24 * 60 * 60

    static func of(_ snapshot: GraphSnapshot, failure: SnapshotError?, stopped: SnapshotStopped?, at now: Date) -> Staleness? {
        if let failure { return .failed(failure) }
        if let stopped { return .stopped(limit: stopped.limit) }
        return now.timeIntervalSince(snapshot.written) > after ? .old : nil
    }
}

nonisolated extension GraphSnapshot {
    /// When the Mac wrote it.
    var written: Date { Date(timeIntervalSince1970: writtenAt / 1000) }
}

/// What the phone says when it can't read the workspace, and the quiet line of a
/// page whose workspace may be out of date (docs/voice-and-words.md: what
/// happened, then what to do). The technical detail goes to the log.
enum ReadWords {
    /// The title of the screen shown in place of a workspace never read.
    static func title(_ error: SnapshotError) -> String {
        switch error {
        case .missing: "No workspace in this folder"
        case .unreadable: "Couldn’t open the workspace"
        case .undecodable: "Couldn’t read the workspace"
        case .newer: "Update Aleph on this iPhone"
        }
    }

    /// The sentences under it.
    static func sentence(_ error: SnapshotError) -> String {
        switch error {
        case .missing:
            "This folder holds nothing from Aleph on the Mac yet. Choose your workspace’s folder, or open this one in Aleph on the Mac first."
        case .unreadable:
            "Aleph couldn’t open the workspace’s files on this iPhone. Check that the folder is still in iCloud Drive, then try again."
        case .undecodable:
            "Aleph couldn’t read what the Mac last saved for this iPhone. Make any change in Aleph on the Mac, and this iPhone reads the workspace again once it arrives."
        case .newer:
            "This workspace was saved by a newer Aleph on the Mac. Update Aleph on this iPhone to open it."
        }
    }

    /// Trying again helps everywhere but a newer Mac's workspace, which waits for an update.
    static func canTryAgain(_ error: SnapshotError) -> Bool {
        if case .newer = error { false } else { true }
    }

    /// The quiet line under every page while the workspace shown may be out of date.
    static func line(_ stale: Staleness, written: Date, now: Date, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        let when = when(written, now: now, locale: locale, timeZone: timeZone)
        switch stale {
        case .failed(.newer):
            return "This is the workspace as of \(when). Update Aleph on this iPhone to see the Mac’s later changes."
        case .failed:
            return "This is the workspace as of \(when). Aleph couldn’t read the Mac’s later changes, and tries again when the Mac next saves."
        case .stopped(let limit):
            return "This is the workspace as of \(when), before it grew past \(limit.formatted(.number.locale(locale))) nodes, the most this iPhone reads."
        case .old:
            return "This is the workspace as of \(when), when Aleph on the Mac saved it."
        }
    }

    /// The same line for the accessibility text sizes, where the full one wraps to six lines and covers the
    /// page (backlog #1897): the moment, then a few words on why. The full line stays as the spoken label.
    static func shortLine(_ stale: Staleness, written: Date, now: Date, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        let when = when(written, now: now, locale: locale, timeZone: timeZone)
        switch stale {
        case .failed(.newer): return "As of \(when). Update Aleph to see later changes."
        case .failed: return "As of \(when). Aleph couldn’t read later changes."
        case .stopped: return "As of \(when), before it grew too large."
        case .old: return "As of \(when)."
        }
    }

    /// A moment as the line names it: its time today, "yesterday at" its time, or
    /// its day as the Calendar writes it (the year only outside this one) and its
    /// time, on the 24-hour clock the Calendar's times take (`DateLabel`).
    static func when(_ date: Date, now: Date, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        calendar.locale = locale
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = calendar
        formatter.timeZone = timeZone
        formatter.dateFormat = "HH:mm"
        let time = formatter.string(from: date)
        if calendar.isDate(date, inSameDayAs: now) { return time }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            return "yesterday at \(time)"
        }
        formatter.dateFormat = calendar.component(.year, from: date) == calendar.component(.year, from: now) ? "EEEE, d MMMM" : "EEEE, d MMMM yyyy"
        return "\(formatter.string(from: date)) at \(time)"
    }
}
