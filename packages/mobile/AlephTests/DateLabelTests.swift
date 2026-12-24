import Foundation
import Testing
@testable import Aleph

// A Date value on the phone (docs/plans/date-display.md, part 3; backlog #1674):
// the desktop's label, by the field's Show setting, in the phone's language.

private let english = Locale(identifier: "en_GB")
private let now = DateComponents(calendar: .init(identifier: .gregorian), year: 2026, month: 12, day: 22).date!

private func label(_ value: String, _ show: DateLabel.Show, _ locale: Locale = english) -> String? {
    DateLabel.text(value, show: show, locale: locale, now: now)
}

@Test func aDateFieldShowingBothReadsAsTheDesktopDoes() {
    #expect(label("2026-10-08", .both) == "Thursday, 8 October")
    #expect(label("2026-10-08T14:00", .both) == "Thursday, 8 October, 14:00")
    #expect(label("2026-10-08T14:00/2026-10-08T15:30", .both) == "Thursday, 8 October, 14:00\u{2060}–\u{2060}15:30")
    #expect(label("2026-10-08T22:00/2026-10-09T01:00", .both) == "Thursday, 8 October, 22:00 – Friday, 9 October, 01:00")
    #expect(label("2026-10-12/2026-10-15", .both) == "Monday, 12 October – Thursday, 15 October")
    // A day of another year names it.
    #expect(label("2012-12-27", .both) == "Thursday, 27 December 2012")
}

@Test func aDateFieldShowingTheDayLeavesTheTimesOut() {
    #expect(label("2026-10-08T14:00", .day) == "Thursday, 8 October")
    #expect(label("2026-10-08T14:00/2026-10-08T15:30", .day) == "Thursday, 8 October")
    #expect(label("2026-10-08T22:00/2026-10-09T01:00", .day) == "Thursday, 8 October – Friday, 9 October")
}

@Test func aDateFieldShowingTheTimeLeavesTheDaysOut() {
    #expect(label("2026-10-08T14:00", .time) == "14:00")
    #expect(label("2026-10-08T14:00/2026-10-08T15:30", .time) == "14:00\u{2060}–\u{2060}15:30")
    #expect(label("2026-10-08T22:00/2026-10-09T01:00", .time) == "22:00 – 01:00")
    // A value with no time reads as its day, so a cell is never empty.
    #expect(label("2026-10-08", .time) == "Thursday, 8 October")
}

@Test func dayAndMonthNamesFollowThePhonesLanguage() {
    #expect(label("2026-10-08T14:00", .both, Locale(identifier: "pt_PT"))?.hasSuffix(", 14:00") == true)
    #expect(label("2026-10-08", .day, Locale(identifier: "pt_PT"))?.contains("quinta") == true)
    #expect(label("2026-10-08", .day, Locale(identifier: "fr_FR"))?.contains("jeudi") == true)
}

@Test func aMissingOrUnknownSettingShowsBoth() throws {
    #expect(DateLabel.Show(nil) == .both)
    #expect(DateLabel.Show("hours") == .both)
    #expect(DateLabel.Show("day") == .day)
    #expect(DateLabel.Show("time") == .time)
    #expect(label("not a date", .both) == nil)
}

@Test func theSnapshotsDateSettingDecodesAndAnOldSnapshotStillDoes() throws {
    func decode(_ json: String) throws -> Field { try JSONDecoder().decode(Field.self, from: Data(json.utf8)) }
    #expect(try decode(#"{"name":"when","type":"date","multi":false,"dateShow":"time"}"#).dateShow == "time")
    #expect(try decode(#"{"name":"when","type":"date","multi":false}"#).dateShow == nil)
}

@Test func aFieldsDateValueDrawsBySettingAndAnOldSnapshotDrawsItsTitle() throws {
    func snapshot(show: String?, date: String?) throws -> GraphSnapshot {
        let setting = show.map { #","dateShow":"\#($0)""# } ?? ""
        let stamp = date.map { #","date":"\#($0)""# } ?? ""
        let json = """
        {"version":1,"writtenAt":0,"orgSha256":"","resultsSha256":"",
         "roots":{"home":"h","library":"h","calendar":"h","tags":"h","pinned":[]},"days":{},"tags":{},
         "fields":{"f":{"name":"when","type":"date","multi":false\(setting)}},
         "nodes":{"h":{"title":"Home","created":0,"updated":0,"fields":[{"field":"f","values":["v"]}]},
                  "v":{"title":"Thursday, 8 October, 14:00","created":0,"updated":0\(stamp)}}}
        """
        return try JSONDecoder().decode(GraphSnapshot.self, from: Data(json.utf8))
    }
    let both = FieldsView.shown("v", field: "f", in: try snapshot(show: "both", date: "2026-10-08T14:00"))
    guard case .node(let bothLabel) = both else { Issue.record("not a node"); return }
    #expect(bothLabel.hasSuffix("14:00"))
    guard case .node(let timeLabel) = FieldsView.shown("v", field: "f", in: try snapshot(show: "time", date: "2026-10-08T14:00")) else { Issue.record("not a node"); return }
    #expect(timeLabel == "14:00")
    // No setting, as in a snapshot from before it: both.
    guard case .node(let oldLabel) = FieldsView.shown("v", field: "f", in: try snapshot(show: nil, date: "2026-10-08T14:00")) else { Issue.record("not a node"); return }
    #expect(oldLabel == bothLabel)
    // No value string: the Mac's title.
    #expect(FieldsView.shown("v", field: "f", in: try snapshot(show: "day", date: nil)) == .node("Thursday, 8 October, 14:00"))
}
