import SwiftUI

// A line of the phone's own, above Today's rows, before any of the first-run
// tips (backlog #1824). The tips were written for the computer on purpose
// (docs/plans/first-run-tips.md), and the first of them, on Today, asks for a
// key the phone has none of. This line says so, and says what the phone does.
// It shows until it is dismissed, once for the install, so a workspace opened
// before this version reaches it too.

nonisolated enum TipsLine {
    /// What it says: the tips are the computer's, then what the phone does.
    static let words = "The tips in this workspace describe Aleph on your computer. On your phone you can read your workspace, search it and add a node under today with Capture."

    /// The setting that holds a dismissal.
    static let dismissedKey = "tipsLineDismissed"

    /// The button that dismisses it.
    static let dismiss = "Dismiss"
}

struct TipsLineView: View {
    @AppStorage(TipsLine.dismissedKey) private var dismissed = false

    var body: some View {
        if !dismissed {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(TipsLine.words)
                    .font(Face.text(.footnote))
                    .foregroundStyle(Ink.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(TipsLine.dismiss, systemImage: "xmark") { dismissed = true }
                    .labelStyle(.iconOnly)
                    .font(Face.text(.footnote, weight: .semibold))
                    .foregroundStyle(Ink.muted)
                    .buttonStyle(.plain)
            }
            .padding(.vertical, 10)
            .overlay(alignment: .bottom) { Rectangle().fill(Ink.rule).frame(height: 1) }
            .padding(.bottom, 16)
            .accessibilityElement(children: .contain)
        }
    }
}
