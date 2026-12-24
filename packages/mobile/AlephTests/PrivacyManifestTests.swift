import Foundation
import Testing

// Apple asks every upload to declare, in PrivacyInfo.xcprivacy, each API on its
// required-reason list the app calls, by category, with a reason. A call the
// manifest doesn't declare earns a warning on an upload, and later a refusal.

/// The calls of each category on Apple's list that Swift code can make, as patterns
/// matched against the app's code (comments left out).
private let requiredReasonCalls: [String: String] = [
    "NSPrivacyAccessedAPICategoryFileTimestamp":
        #"\b(creationDate|modificationDate|fileModificationDate|contentModificationDate|creationDateKey|contentModificationDateKey)\b|\b(f?stat|fstatat|lstat|f?getattrlist|getattrlistat|getattrlistbulk)\s*\("#,
    "NSPrivacyAccessedAPICategorySystemBootTime": #"\b(systemUptime|mach_absolute_time)\b"#,
    "NSPrivacyAccessedAPICategoryDiskSpace":
        #"\b(volumeAvailableCapacity\w*|volumeTotalCapacity\w*|systemFreeSize|systemSize|f?statv?fs)\b"#,
    "NSPrivacyAccessedAPICategoryActiveKeyboards": #"\bactiveInputModes\b"#,
    "NSPrivacyAccessedAPICategoryUserDefaults": #"\b(UserDefaults|AppStorage)\b"#,
]

/// The categories the app's code calls, and the files that call each.
private func categoriesCalled(in folder: URL) throws -> [String: Set<String>] {
    var called: [String: Set<String>] = [:]
    let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)?
        .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" } ?? []
    for file in files {
        let code = try String(contentsOf: file, encoding: .utf8)
            .components(separatedBy: "\n")
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
        for (category, pattern) in requiredReasonCalls where code.range(of: pattern, options: .regularExpression) != nil {
            called[category, default: []].insert(file.lastPathComponent)
        }
    }
    return called
}

/// The manifest's categories, each with its reasons.
private func categoriesDeclared(in manifest: URL) throws -> [String: [String]] {
    let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: manifest), format: nil) as? [String: Any]
    let entries = plist?["NSPrivacyAccessedAPITypes"] as? [[String: Any]] ?? []
    var declared: [String: [String]] = [:]
    for entry in entries {
        guard let category = entry["NSPrivacyAccessedAPIType"] as? String else { continue }
        declared[category] = entry["NSPrivacyAccessedAPITypeReasons"] as? [String] ?? []
    }
    return declared
}

/// Every required-reason category the code calls is declared with a reason, and the
/// manifest declares none the code no longer calls.
@Test func thePrivacyManifestDeclaresEveryRequiredReasonCallTheAppMakes() throws {
    let folder = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Aleph")
    let called = try categoriesCalled(in: folder)
    let declared = try categoriesDeclared(in: folder.appending(path: "PrivacyInfo.xcprivacy"))
    #expect(Set(called.keys) == Set(declared.keys), "called: \(called)")
    for (category, reasons) in declared { #expect(!reasons.isEmpty, "\(category) has no reason") }
}

/// The app reads the snapshot's date and size in the folder the person picked in Files,
/// which is reason 3B52.1: metadata of files the user granted access to.
@Test func theSnapshotsDateIsReadForAFolderThePersonPicked() throws {
    let folder = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Aleph")
    let declared = try categoriesDeclared(in: folder.appending(path: "PrivacyInfo.xcprivacy"))
    #expect(declared["NSPrivacyAccessedAPICategoryFileTimestamp"] == ["3B52.1"])
}
