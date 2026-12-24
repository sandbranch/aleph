import Foundation

/// A Calendar node's name as the Mac draws it (`calendarLabel`, `packages/shared/src/calendar-names.ts`):
/// a year `2026`, a month `November`, a day `Thursday, 19 November`, and `Thursday, 27 December 2012`
/// for a day of another year than this one. The heading in the file is Org's datetree form
/// (`2026-11 November`, `2026-11-19 Thursday`), read by its date as the Mac reads it: the word after
/// the date is not checked. Where a node sits under Calendar says its level (the Mac's `calendarLevelAt`):
/// depth 1 a year, 2 a month, 3 a day. A heading that does not read at its level keeps its own text.
/// The names are the Mac's English ones, as its constants are.
nonisolated enum CalendarNames {
    enum Level: Equatable, Sendable { case year, month, day }

    /// What a Calendar node shows: `name` as a row or a page title, and `bare`, the name a trail
    /// shows under its year's crumb, a day with no year.
    struct Entry: Equatable, Sendable {
        let level: Level
        let name: String
        let bare: String
    }

    static let monthNames = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ]
    static let dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

    /// A level's name for a heading, or nil when the text doesn't read at that level.
    /// `year`: this year, whose days show no year (`now`'s, the Mac's `new Date().getFullYear()`).
    static func entry(_ level: Level, _ text: String, now: Date = .now) -> Entry? {
        let t = text.trimmingCharacters(in: .whitespaces)
        switch level {
        case .year:
            guard t.count == 4, t.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
            return Entry(level: .year, name: t, bare: t)
        case .month:
            guard let p = parts(t, count: 2), (1...12).contains(p[1]) else { return nil }
            let name = monthNames[p[1] - 1]
            return Entry(level: .month, name: name, bare: name)
        case .day:
            guard let p = parts(t, count: 3), let weekday = weekday(p[0], p[1], p[2]) else { return nil }
            let bare = "\(dayNames[weekday]), \(p[2]) \(monthNames[p[1] - 1])"
            return Entry(level: .day, name: p[0] == thisYear(now) ? bare : "\(bare) \(p[0])", bare: bare)
        }
    }

    /// A day's name from its date, `Thursday, 19 November`, as the day's own page titles it.
    static func day(_ y: Int, _ m: Int, _ d: Int, now: Date = .now) -> String? {
        entry(.day, String(format: "%04d-%02d-%02d X", y, m, d), now: now)?.name
    }

    /// Each Calendar node's entry by its id, from the nodes under the Calendar root: years, their
    /// months, their days. A node whose heading doesn't read at its depth has none.
    static func entries(in s: GraphSnapshot, now: Date = .now) -> [String: Entry] {
        var out: [String: Entry] = [:]
        let levels: [Level] = [.year, .month, .day]
        func walk(_ id: String, depth: Int) {
            guard depth < levels.count, let node = s.nodes[id] else { return }
            for row in node.rows ?? [] {
                if let child = s.nodes[row.id], let e = entry(levels[depth], child.title, now: now) { out[row.id] = e }
                walk(row.id, depth: depth + 1)
            }
        }
        walk(s.roots.calendar, depth: 0)
        return out
    }

    /// The numbers of `2026-11` or `2026-11-19`, followed by one word of letters.
    private static func parts(_ t: String, count: Int) -> [Int]? {
        let halves = t.split(separator: " ", omittingEmptySubsequences: false)
        guard halves.count == 2, !halves[1].isEmpty,
              halves[1].unicodeScalars.allSatisfy({ CharacterSet.letters.contains($0) || CharacterSet.nonBaseCharacters.contains($0) })
        else { return nil }
        let numbers = halves[0].split(separator: "-", omittingEmptySubsequences: false)
        let widths = [4, 2, 2]
        guard numbers.count == count else { return nil }
        var out: [Int] = []
        for (i, n) in numbers.enumerated() {
            guard n.count == widths[i], n.allSatisfy({ $0.isASCII && $0.isNumber }), let v = Int(n) else { return nil }
            out.append(v)
        }
        return out
    }

    private static func gregorian() -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }

    /// The weekday, 0 for Sunday, of a real date; nil for an impossible one.
    private static func weekday(_ y: Int, _ m: Int, _ d: Int) -> Int? {
        let c = gregorian()
        guard let date = c.date(from: DateComponents(year: y, month: m, day: d, hour: 12)),
              c.component(.month, from: date) == m, c.component(.day, from: date) == d
        else { return nil }
        return c.component(.weekday, from: date) - 1
    }

    private static func thisYear(_ now: Date) -> Int {
        Calendar(identifier: .gregorian).component(.year, from: now)
    }
}

extension CalendarNames {
    /// The rows the Calendar's page opens as it shows (backlog #1825): the
    /// year it is now and, inside it, this month, so this month's days show
    /// and today's page is one tap away. A year or month the Calendar doesn't
    /// hold yet stays out; any other page opens nothing. `rows` lays the page
    /// out with the rows it is given open (`Outline.rows`).
    static func opening(
        of page: String, in s: GraphSnapshot, entries: [String: Entry], now: Date = .now,
        rows: (Set<String>) -> [VisibleRow]
    ) -> Set<String> {
        guard page == s.roots.calendar else { return [] }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let date = calendar.dateComponents([.year, .month], from: now)
        guard let y = date.year, let m = date.month else { return [] }
        var open: Set<String> = []
        guard let year = rows(open).first(where: { $0.depth == 0 && entries[$0.node] == Entry(level: .year, name: String(y), bare: String(y)) }) else { return open }
        open.insert(year.id)
        let month = monthNames[m - 1]
        if let row = rows(open).first(where: { $0.parent == year.id && entries[$0.node] == Entry(level: .month, name: month, bare: month) }) {
            open.insert(row.id)
        }
        return open
    }
}
