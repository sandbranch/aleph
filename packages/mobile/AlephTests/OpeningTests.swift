import Testing
@testable import Aleph

@Test func openingTitleNamesTheFolder() {
    #expect(OpeningWords.title("showoff") == "Opening showoff…")
}

@Test func openingLineSaysWhatIsHappeningInPlainWords() {
    #expect(OpeningWords.line(for: .notDownloaded) == "iCloud is still downloading your notes…")
    #expect(OpeningWords.line(for: .downloaded) == "Reading your notes…")
    #expect(OpeningWords.line(for: nil) == "Reading your notes…")
    for state in [DownloadState.notDownloaded, .downloaded, nil] {
        #expect(!OpeningWords.line(for: state).lowercased().contains("snapshot"))
    }
}

@Test func openingBarFillsOnlyFromAUsablePercentage() {
    #expect(OpeningWords.fraction(nil) == nil)
    #expect(OpeningWords.fraction(.nan) == nil)
    #expect(OpeningWords.fraction(42) == 0.42)
    #expect(OpeningWords.fraction(140) == 1)
    #expect(OpeningWords.fraction(-3) == 0)
}
