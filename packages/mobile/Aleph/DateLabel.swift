import Foundation

/// A Date value as its field's cell labels it (docs/plans/date-display.md, part 3;
/// backlog #1674): the desktop's `dateValueLabel` in Swift. The snapshot's `date`
/// is the value string (`2026-10-08`, `2026-10-08T14:00`, a range as two joined by
/// `/`), the field's `dateShow` is `day`, `time` or `both`. Day and month names
/// are in the phone's language, as the desktop's are in the computer's; the order
/// of the words and the 24-hour clock are the desktop's.
nonisolated enum DateLabel {
    /// What a Date field shows of a value. A missing or unknown setting is both.
    enum Show: Equatable {
        case day, time, both

        init(_ word: String?) {
            switch word {
            case "day": self = .day
            case "time": self = .time
            default: self = .both
            }
        }
    }

    private struct Point {
        let y: Int, m: Int, d: Int
        let time: (h: Int, min: Int)?

        var dayKey: String { "\(y)-\(m)-\(d)" }
    }

    /// The label, or nil when `value` is no date value string.
    static func text(
        _ value: String,
        show: Show,
        locale: Locale = .current,
        now: Date = .now
    ) -> String? {
        let parts = value.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.count <= 2, let start = point(parts[0]) else { return nil }
        var end: Point?
        if parts.count == 2 {
            guard let last = point(parts[1]) else { return nil }
            end = last
        }
        func day(_ p: Point) -> String { dayLabel(p, locale: locale, now: now) }
        func clock(_ t: (h: Int, min: Int)) -> String { String(format: "%02d:%02d", t.h, t.min) }
        // A range of times on one day stays on one line: word joiners on both sides of
        // the dash take away the break a line would otherwise make after it.
        let timeDash = "\u{2060}–\u{2060}"

        if show == .day {
            guard let end, end.dayKey != start.dayKey else { return day(start) }
            return "\(day(start)) – \(day(end))"
        }
        if show == .time, let time = start.time {
            guard let endTime = end?.time, let end else { return clock(time) }
            return "\(clock(time))\(end.dayKey == start.dayKey ? timeDash : " – ")\(clock(endTime))"
        }
        let first = start.time.map { "\(day(start)), \(clock($0))" } ?? day(start)
        guard let end else { return first }
        if end.dayKey == start.dayKey, start.time != nil, let endTime = end.time { return "\(first)\(timeDash)\(clock(endTime))" }
        let last = end.time.map { "\(day(end)), \(clock($0))" } ?? day(end)
        return "\(first) – \(last)"
    }

    /// "Thursday, 8 October", and "Thursday, 27 December 2012" for a day of another year.
    private static func dayLabel(_ p: Point, locale: Locale, now: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = locale
        guard let date = calendar.date(from: DateComponents(year: p.y, month: p.m, day: p.d, hour: 12)) else { return "\(p.d)" }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = calendar
        formatter.dateFormat = calendar.component(.year, from: now) == p.y ? "EEEE, d MMMM" : "EEEE, d MMMM yyyy"
        return formatter.string(from: date)
    }

    private static func point(_ s: String) -> Point? {
        let halves = s.split(separator: "T", omittingEmptySubsequences: false).map(String.init)
        guard halves.count <= 2 else { return nil }
        let day = halves[0].split(separator: "-", omittingEmptySubsequences: false).compactMap { Int($0) }
        guard day.count == 3, (1...12).contains(day[1]), (1...31).contains(day[2]) else { return nil }
        guard halves.count == 2 else { return Point(y: day[0], m: day[1], d: day[2], time: nil) }
        let clock = halves[1].split(separator: ":", omittingEmptySubsequences: false).compactMap { Int($0) }
        guard clock.count == 2, (0...23).contains(clock[0]), (0...59).contains(clock[1]) else { return nil }
        return Point(y: day[0], m: day[1], d: day[2], time: (clock[0], clock[1]))
    }
}
