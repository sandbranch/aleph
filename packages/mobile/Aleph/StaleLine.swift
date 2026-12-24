import SwiftUI

/// The quiet line at the foot of every page while the workspace it shows may be
/// out of date (backlog #1808): a later read failed, the Mac stopped writing, or
/// nothing has come from the Mac for a day. One line or two in the faint caption,
/// above the bottom bar, and the page under it works as before.
private struct StaleLine: ViewModifier {
    @Environment(Graph.self) private var graph
    @Environment(\.dynamicTypeSize) private var typeSize

    func body(content: Content) -> some View {
        content.safeAreaBar(edge: .bottom) {
            // Once a minute, so a day's wait passing shows without a notice.
            TimelineView(.everyMinute) { context in
                if let snapshot = graph.snapshot, let stale = graph.staleness(at: context.date) {
                    let full = ReadWords.line(stale, written: snapshot.written, now: context.date)
                    // At the accessibility sizes the line shortens and takes at most four lines, so the bar
                    // never grows over what a person reads (#1897); VoiceOver still speaks the whole line.
                    Text(typeSize.isAccessibilitySize ? ReadWords.shortLine(stale, written: snapshot.written, now: context.date) : full)
                        .lineLimit(typeSize.isAccessibilitySize ? 4 : nil)
                        .accessibilityLabel(full)
                        .font(Face.text(.caption))
                        .foregroundStyle(Ink.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 6)
                        .accessibilityIdentifier("stale-line")
                }
            }
        }
    }
}

extension View {
    func staleLine() -> some View {
        modifier(StaleLine())
    }
}
