import Foundation
import Testing
@testable import Aleph

// The phone's own line about the tips (backlog #1824): it says the tips are the
// computer's and what the phone does, and asks for nothing the phone can't.

@Test func theTipsLineSaysTheTipsAreTheComputersAndWhatThePhoneDoes() {
    let words = TipsLine.words
    #expect(words.contains("describe Aleph on your computer"))
    // What the phone does: read the workspace, search it, capture into today.
    for part in ["read your workspace", "search it", "Capture", "today"] {
        #expect(words.contains(part), "\(part)")
    }
    // The button it names is the one the bottom bar has.
    #expect(words.contains("with Capture"))
}

@Test func theTipsLineAsksForNothingThePhoneCannotDo() {
    // A key, a click or a typing instruction is the computer's.
    let lower = TipsLine.words.lowercased()
    for word in ["press", "click", "type ", "⌘", "ctrl", "right-click", "double-click"] {
        #expect(!lower.contains(word), "\(word)")
    }
}

@Test func theTipsLineHasItsOwnWordsForDismissing() {
    #expect(TipsLine.dismiss == "Dismiss")
    #expect(!TipsLine.dismissedKey.isEmpty)
}
