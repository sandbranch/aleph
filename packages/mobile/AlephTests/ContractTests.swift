import Foundation
import Testing
@testable import Aleph

// The two halves of the contract with the desktop: the capture the phone
// writes, which `packages/shared`'s tests read through `isPhoneCapture`,
// and the snapshot the desktop writes, which the phone decodes.

/// A file in the repo, read from the Mac's disk: the simulator runs on it.
private func repoFile(_ path: String) throws -> Data {
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    return try Data(contentsOf: root.appending(path: path))
}

@Test func captureEncodesAsTheFixture() throws {
    let capture = PhoneCapture(
        day: "2026-10-20",
        draft: CaptureDraft(
            id: "c0000000-0000-4000-a000-000000000001",
            content: "Call Ana about the frame",
            note: "Before Friday",
            tags: ["idea"],
            task: nil,
            createdAt: 1_760_950_200_000
        )
    )
    let fixture = try repoFile("shared/fixtures/phone-capture.json")
    #expect(String(decoding: try capture.encoded(), as: UTF8.self) + "\n" == String(decoding: fixture, as: UTF8.self))
}

@Test func aCaptureWritesItsMissingTaskAsNull() throws {
    let json = try JSONSerialization.jsonObject(with: PhoneCapture.make(content: "x").encoded()) as! [String: Any]
    let draft = json["draft"] as! [String: Any]
    #expect(draft["task"] is NSNull)
}

@Test func aCapturesIdIsALowercaseUUID() {
    let id = PhoneCapture.make(content: "x").draft.id
    #expect(id == id.lowercased())
    #expect(UUID(uuidString: id) != nil)
}

@Test func theDayIsThePhonesOwn() {
    // 23:30 on the 20th in Lisbon is the 21st in Tokyo.
    let date = ISO8601DateFormatter().date(from: "2026-10-20T22:30:00Z")!
    #expect(dayString(date, in: TimeZone(identifier: "Europe/Lisbon")!) == "2026-10-20")
    #expect(dayString(date, in: TimeZone(identifier: "Asia/Tokyo")!) == "2026-10-21")
}

@Test func theSnapshotFixtureDecodes() throws {
    let snapshot = try JSONDecoder().decode(GraphSnapshot.self, from: try repoFile("shared/fixtures/snapshot.json"))
    #expect(snapshot.version == 1)
    #expect(snapshot.nodes[snapshot.roots.home] != nil)
    let runs = snapshot.nodes.values.flatMap { $0.runs ?? [] }
    #expect(runs.contains { if case .link = $0.kind { true } else { false } })
    // A formula in a sentence (FX5): a text run with what the Mac worked out.
    let sentence = try #require(snapshot.nodes.values.first { $0.title == "We spend {=Monthly*12} a year and {=Monthly/0} a guest" })
    // Each with the node it links to (backlog #1838).
    let monthly = try #require(snapshot.nodes.first { $0.value.title == "Monthly =SUM(CHILDREN)" }?.key)
    #expect(sentence.runs?.compactMap(\.formula) == [
        SnapshotFormula(name: nil, value: "11\u{202F}580", error: nil, links: [monthly]),
        SnapshotFormula(name: nil, value: nil, error: .init(token: "#DIV/0!", words: "This formula divides by zero."), links: [monthly]),
    ])
    #expect(String(RowText.string(of: sentence, tags: [:]).characters) == "We spend 11\u{202F}580 a year and #DIV/0! a guest")
    // A formula whose value is a list (FX6): its words as its value, a list of nodes in the
    // node's results, a list of plain values in its formula's items, an empty list in neither.
    let costs = try #require(snapshot.nodes.values.first { $0.title == "Costs =DESCENDANTS([[Monthly]])" })
    #expect(costs.formula == SnapshotFormula(name: "Costs", value: "800, 120 and 45", error: nil, links: [monthly]))
    #expect(costs.results?.compactMap { snapshot.nodes[$0]?.title } == ["Rent =800", "Food =120", "45"])
    let halves = try #require(snapshot.nodes.values.first { $0.title == "Halves =DESCENDANTS([[Monthly]])/2" })
    #expect(halves.formula == SnapshotFormula(name: "Halves", value: "400, 60 and 22.5", error: nil, items: ["400", "60", "22.5"], links: [monthly]))
    #expect(halves.results == nil)
    let none = try #require(snapshot.nodes.values.first { $0.formula?.name == "Over a thousand" })
    #expect(none.formula == SnapshotFormula(name: "Over a thousand", value: "None", error: nil, links: [monthly]))
    #expect(none.results == nil)
    // A Cards list: each card's picture and fields, by the id of a row (backlog #1773).
    let garden = try #require(snapshot.nodes.values.first { $0.title == "Garden reading" })
    #expect(garden.layout == "cards")
    let rating = try #require(snapshot.fields.first { $0.value.name == "rating" }?.key)
    let company = try #require(snapshot.fields.first { $0.value.name == "company" }?.key)
    #expect(garden.cards == SnapshotCards(
        fit: true,
        pictures: [
            "f3000000-0000-4000-a000-000000000002": "assets/pear-tree.jpg",
            "f3000000-0000-4000-a000-000000000003": "assets/greenhouse.png",
        ],
        fields: [
            "f3000000-0000-4000-a000-000000000002": [rating, company],
            "f3000000-0000-4000-a000-000000000004": [rating],
        ]
    ))
}

@Test func aFormulasListDecodesWithHowManyItemsAreLeftOutAndAnOlderFormulaWithNeither() throws {
    func formula(_ json: String) throws -> SnapshotFormula {
        try JSONDecoder().decode(SnapshotFormula.self, from: Data(json.utf8))
    }
    let cut = try formula(#"{"name":"Ratings","value":"5, 4 and 248 more","items":["5","4"],"more":248}"#)
    #expect(cut == SnapshotFormula(name: "Ratings", value: "5, 4 and 248 more", error: nil, items: ["5", "4"], more: 248))
    // A list of nodes past what the snapshot holds: the count alone in the formula, the nodes in the node's results.
    #expect(try formula(#"{"value":"Ana, Rui and 3 more","more":3}"#) == SnapshotFormula(name: nil, value: "Ana, Rui and 3 more", error: nil, more: 3))
    // A formula as every snapshot before FX6 wrote it: the version stays 1.
    let before = try formula(#"{"name":"Rent","value":"800"}"#)
    #expect(before.items == nil)
    #expect(before.more == nil)
}

/// The parity fixture of a page's relations (backlog #1801), which the desktop's `snapshot.test.ts` writes: a
/// snapshot, and for each of its nodes the place its page is reached through and the groups the Mac lists there.
private struct RelationsFixture: Decodable {
    struct Page: Decodable {
        let cameThrough: String?
        let groups: [Group]
    }

    struct Group: Decodable {
        let title: String
        let entries: [String]
    }

    let snapshot: GraphSnapshot
    let nodes: [String: Page]
}

@Test func aPagesGroupsMatchTheMacsGroupForGroup() async throws {
    let fixture = try JSONDecoder().decode(RelationsFixture.self, from: try repoFile("shared/fixtures/relations.json"))
    let derived = await Derived.of(fixture.snapshot)
    let search = SearchIndex.build(fixture.snapshot)
    // The phone lists no Clippings.
    let notYet: Set<String> = ["Clippings", "Clipped from", "Other clippings"]
    var compared = 0
    var differences: [String] = []
    for (id, page) in fixture.nodes.sorted(by: { $0.key < $1.key }) {
        // A node the snapshot leaves out, an empty day, is no row the phone can list: the Mac's Unlinked mentions
        // of a year list its empty days, since their text says the year.
        let mac = page.groups.filter { !notYet.contains($0.title) }.map { g in
            RelationsFixture.Group(title: g.title, entries: g.entries.filter { fixture.snapshot.nodes[$0] != nil })
        }
        var phone = derived.relations.groups(of: id, cameThrough: page.cameThrough)
        // Unlinked mentions land last, from the search index (step 4).
        let unlinked = search.unlinked(of: id, in: derived.relations)
        if !unlinked.isEmpty { phone.append(RelationIndex.Group(title: RelationIndex.unlinkedTitle, kind: .unlinked, entries: unlinked)) }
        compared += mac.count
        let title = fixture.snapshot.nodes[id]?.title ?? id
        if phone.map(\.title) != mac.map(\.title) {
            differences.append("\(title): the Mac lists \(mac.map(\.title)), the phone \(phone.map(\.title))")
            continue
        }
        for (m, p) in zip(mac, phone) {
            // A fresh load stamps every place with one time, so the Mac's own Cloned in order isn't stable (#1816).
            let same = m.title == "Cloned in" ? m.entries.sorted() == p.entries.map(\.node).sorted() : m.entries == p.entries.map(\.node)
            if !same { differences.append("\(title), \(m.title): the Mac lists \(m.entries), the phone \(p.entries.map(\.node))") }
        }
    }
    #expect(compared > 30)
    #expect(differences.isEmpty, "\(differences.count) of \(compared) groups differ:\n\(differences.joined(separator: "\n"))")
}

@Test func theStoppedMarkerFixtureDecodes() throws {
    // Written by the desktop's snapshot test past a lowered limit (EA15b part 13).
    let stopped = try JSONDecoder().decode(SnapshotStopped.self, from: try repoFile("shared/fixtures/snapshot-stopped.json"))
    #expect(stopped.version == 1)
    #expect(stopped.blocks > stopped.limit)
    #expect(stopped.writtenAt > 0)
}
