import Foundation

/// What the first screen keeps on the phone (backlog #1887): the day the Calendar tile last
/// showed, for each workspace, and whether the fold under the tiles is open. Both are the
/// phone's own state, in its defaults, and stay after the app is quit.
struct HomeKept {
    var defaults: UserDefaults = .standard

    static let foldKey = "homeFoldOpen"

    private func dayKey(_ workspace: String) -> String { "calendarLastDay:\(workspace)" }

    /// The day the Calendar tile opens on, or nil the first time (then today).
    func day(in workspace: String) -> String? {
        defaults.string(forKey: dayKey(workspace))
    }

    func keep(day: String, in workspace: String) {
        defaults.set(day, forKey: dayKey(workspace))
    }

    var foldOpen: Bool {
        get { defaults.bool(forKey: Self.foldKey) }
        nonmutating set { defaults.set(newValue, forKey: Self.foldKey) }
    }
}
