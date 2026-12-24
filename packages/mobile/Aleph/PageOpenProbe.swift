#if ALEPH_PROBE
import OSLog
import QuartzCore
import SwiftUI

/// Times a page's open, from the push to its first frame on screen (backlog #1818), in a build made with
/// `SWIFT_ACTIVE_COMPILATION_CONDITIONS=ALEPH_PROBE`, which a Release build can take. Launched with
/// `-AlephFolder <path> -AlephProbeOpen <id>,<id> -AlephProbeRuns <n>`, it waits for search's words, then opens each
/// page from the list at the root `n` times, a second apart, and logs each open's times from the push: the page's
/// `onAppear`, its view joining the window (the navigation's transition starting, in the transaction that draws the
/// page's first frame), and the first display frame after that. Each open is also an interval among Instruments'
/// points of interest, with events at those steps, to cut a Time Profiler trace to it
/// (`xcrun xctrace record --template 'Time Profiler' --device <udid> --launch -- <app> <arguments>`). The folder:
/// `scripts/page-open-workspace.py`.
@MainActor
enum PageOpenProbe {
    private static var pushedAt: CFTimeInterval?
    private static var appearedAt: CFTimeInterval?
    private static var inWindowAt: CFTimeInterval?
    private static var framedAt: CFTimeInterval?
    private static var ticker: Ticker?
    private static let signposter = OSSignposter(subsystem: "com.aleph.mobile", category: .pointsOfInterest)
    private static var interval: OSSignpostIntervalState?

    /// Runs the opens the launch arguments ask for; nothing without them.
    static func run(graph: Graph, nav: Navigator) async {
        guard let list = UserDefaults.standard.string(forKey: "AlephProbeOpen") else { return }
        let ids = list.split(separator: ",").map(String.init)
        let runs = max(1, UserDefaults.standard.integer(forKey: "AlephProbeRuns"))
        while !graph.search.answers { try? await Task.sleep(for: .milliseconds(200)) }
        nav.path = []
        try? await Task.sleep(for: .seconds(2))
        log("probe: start")
        for run in 1 ... runs {
            for id in ids {
                appearedAt = nil
                inWindowAt = nil
                framedAt = nil
                interval = signposter.beginInterval("open", "\(id, privacy: .public) \(run)")
                pushedAt = CACurrentMediaTime()
                ticker = Ticker(tick)
                nav.open(id)
                try? await Task.sleep(for: .milliseconds(900))
                ticker?.stop()
                ticker = nil
                if let pushed = pushedAt, let appeared = appearedAt, let inWindow = inWindowAt, let framed = framedAt {
                    let ms = { ($0 - pushed) * 1000 }
                    log(String(format: "probe: open %@ run %d frame %.1f ms; appear %.1f ms, in window %.1f ms", id, run, ms(framed), ms(appeared), ms(inWindow)))
                } else {
                    log("probe: open \(id) run \(run) not timed")
                }
                pushedAt = nil
                nav.path = []
                try? await Task.sleep(for: .milliseconds(900))
            }
        }
        log("probe: done")
    }

    /// The page appeared: SwiftUI ran its `onAppear`, which can come before the transition starts.
    static func appeared() {
        guard pushedAt != nil, appearedAt == nil else { return }
        appearedAt = CACurrentMediaTime()
        signposter.emitEvent("appeared")
    }

    /// A display frame: the first one after the page's view joined the window closes the open.
    private static func tick() {
        guard inWindowAt != nil, framedAt == nil else { return }
        framedAt = CACurrentMediaTime()
        if let interval { signposter.endInterval("open", interval) }
        interval = nil
        ticker?.stop()
        ticker = nil
    }

    /// The page's view joined the window: the transition started, in the transaction that draws its first frame.
    fileprivate static func joinedWindow() {
        guard pushedAt != nil, inWindowAt == nil else { return }
        inWindowAt = CACurrentMediaTime()
        signposter.emitEvent("in window")
    }

    /// A display link, called at every frame until stopped.
    private final class Ticker: NSObject {
        private var link: CADisplayLink?
        private let tick: () -> Void

        init(_ tick: @escaping () -> Void) {
            self.tick = tick
            super.init()
            let link = CADisplayLink(target: self, selector: #selector(fire))
            link.add(to: .main, forMode: .common)
            self.link = link
        }

        @objc private func fire() { tick() }

        func stop() {
            link?.invalidate()
            link = nil
        }
    }
}

/// An empty view behind a page that tells the probe when the page joins the window.
struct PageOpenMarker: UIViewRepresentable {
    final class Marker: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { PageOpenProbe.joinedWindow() }
        }
    }

    func makeUIView(context: Context) -> Marker {
        let view = Marker()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: Marker, context: Context) {}
}
#endif
