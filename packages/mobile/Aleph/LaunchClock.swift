import Darwin
import Foundation

/// The time since the app's process started, for the log's measures of an open (backlog #1812): the snapshot
/// decoded, `Derived` worked out, Today's first frame and search ready, each once a launch with the memory then.
enum LaunchClock {
    /// When the kernel started the process, or the first ask when it can't say.
    nonisolated static let started: Date = {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0 else { return .now }
        let start = info.kp_proc.p_un.__p_starttime
        return Date(timeIntervalSince1970: Double(start.tv_sec) + Double(start.tv_usec) / 1e6)
    }()

    /// The milliseconds since the process started.
    nonisolated static var ms: Double { Date.now.timeIntervalSince(started) * 1000 }

    private static var marked: Set<String> = []

    /// Logs `step` with the time since launch and the memory then, the first time it happens.
    static func mark(_ step: String) {
        guard marked.insert(step).inserted else { return }
        let memory = memoryFootprint()
        log(String(format: "%@ %.0f ms after launch; memory %.0f MB, at most %.0f MB", step, ms, memory?.now ?? 0, memory?.peak ?? 0))
    }
}
