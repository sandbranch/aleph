import Foundation
import SwiftUI
import Testing
@testable import Aleph

// A formula row on the phone (docs/plans/fx2-formula-rows.md, 2.10): the Mac
// works out each value and the snapshot carries it. The fixture is the
// desktop's contract; the rows below are the invented household budget in it.

private func fixture() throws -> GraphSnapshot {
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let data = try Data(contentsOf: root.appending(path: "shared/fixtures/snapshot.json"))
    return try JSONDecoder().decode(GraphSnapshot.self, from: data)
}

private func formulaRow(_ snapshot: GraphSnapshot, _ title: String) -> SnapshotNode {
    snapshot.nodes.values.first { $0.title == title }!
}

@Test func aNamedFormulaShowsItsNameAndValue() throws {
    let snapshot = try fixture()
    let monthly = formulaRow(snapshot, "Monthly =SUM(CHILDREN)")
    #expect(monthly.kind == "formula")
    #expect(FormulaRest.parts(monthly.formula!) == ["Monthly", "965"])
    #expect(FormulaRest.parts(formulaRow(snapshot, "Yearly =[[Monthly]]*12").formula!) == ["Yearly", "11\u{202F}580"])
}

@Test func aFormulaInErrorShowsItsTokenAndWords() throws {
    let snapshot = try fixture()
    let loop = FormulaRest.parts(formulaRow(snapshot, "Loop A =[[Loop B]]").formula!)
    #expect(loop == ["Loop A", "#REF!", "This formula reads its own value, through the formulas it links."])
    // No name: the error alone.
    #expect(FormulaRest.parts(formulaRow(snapshot, "=1/0").formula!) == ["#DIV/0!", "This formula divides by zero."])
}

@Test func aNodeWithNoFormulaShowsItsTitle() throws {
    let snapshot = try fixture()
    let plain = formulaRow(snapshot, "45")
    #expect(plain.kind == nil)
    #expect(plain.formula == nil)
    #expect(Outline.hasContent(plain) == false)
}

@Test func theBudgetsRowsAreAllInTheSnapshot() throws {
    let snapshot = try fixture()
    let formulas = snapshot.nodes.values.filter { $0.kind == "formula" }
    // The budget's seven, the two invoices' Notes and Total's own formula (FX4), and the three whose value is a list (FX6).
    #expect(formulas.count == 13)
    #expect(formulas.allSatisfy { $0.formula != nil })
}

// A formula whose value is a list (docs/plans/fx6-nodes-and-lists.md, D30): the
// row at rest shows the list in words, which the Mac wrote as its value, and
// the row opens on its items.
@Test func aListFormulaShowsItsListInWordsAndOpensOnItsItems() throws {
    let snapshot = try fixture()
    let costs = formulaRow(snapshot, "Costs =DESCENDANTS([[Monthly]])")
    #expect(FormulaRest.parts(costs.formula!) == ["Costs", "800, 120 and 45"])
    #expect(Outline.hasContent(costs))
    // Plain values alone are something to open too.
    let halves = formulaRow(snapshot, "Halves =DESCENDANTS([[Monthly]])/2")
    #expect(FormulaRest.parts(halves.formula!) == ["Halves", "400, 60 and 22.5"])
    #expect(halves.rows == nil && halves.results == nil)
    #expect(Outline.hasContent(halves))
    // An empty list says None, and has nothing to open.
    let none = snapshot.nodes.values.first { $0.formula?.name == "Over a thousand" }!
    #expect(FormulaRest.parts(none.formula!) == ["Over a thousand", "None"])
    #expect(Outline.hasContent(none) == false)
}

// A property's values on the phone (docs/plans/fx4-formulas-in-fields.md,
// 2.16): a value that is a formula draws its result, or its error's token; a
// property set by a formula comes as the value the Mac worked out, as text.
@Test func aFormulaValueDrawsItsResultAndAComputedPropertyItsValue() throws {
    let snapshot = try fixture()
    let invoice = formulaRow(snapshot, "Invoice 7")
    // Each field's values as drawn, by the field's name.
    func shown(_ node: SnapshotNode) throws -> [String: [FieldsView.Shown]] {
        let fields = try #require(node.fields)
        return Dictionary(uniqueKeysWithValues: fields.map { (snapshot.fields[$0.field]?.name ?? $0.field, $0.values.map { FieldsView.shown($0, in: snapshot) }) })
    }
    #expect(try shown(invoice) == ["total": [.text("36")], "note": [.result("24")]])
    // A Note in error: the Total that reads it holds the error's token, as text.
    #expect(try shown(formulaRow(snapshot, "Invoice 8")) == ["total": [.text("#DIV/0!")], "note": [.error("#DIV/0!")]])
    // A value that is a node and no formula: its title.
    let project = formulaRow(snapshot, "Project")
    let status = try #require(project.fields?.first)
    #expect(FieldsView.shown(status.values[0], in: snapshot) == .node(snapshot.nodes[status.values[0]]!.title))
}

// A formula in a sentence on the phone (docs/plans/fx5-formulas-in-a-sentence.md,
// 2.17): a text run whose `s` is the formula as plain text and whose `formula`
// holds what the Mac worked out. The phone draws the value, or the error's
// token in the danger ink, where it would draw `s`, and `s` while there is neither.

/// A row of the runs a snapshot would write, in JSON: `SnapshotRun` decodes alone.
private func sentence(_ json: String) throws -> SnapshotNode {
    let runs = try JSONDecoder().decode([SnapshotRun].self, from: Data(json.utf8))
    return SnapshotNode(
        title: runs.map(\.s).joined(), runs: runs, kind: nil, note: nil, task: nil, closedAt: nil, created: 0, updated: 0,
        tags: nil, aliases: nil, fields: nil, rows: nil, results: nil, orphan: nil
    )
}

private let worked = """
[{"t":"text","s":"Rent is "},{"t":"text","s":"{=Monthly-165}","formula":{"value":"800"}},{"t":"text","s":" a month"}]
"""

private func drawn(_ node: SnapshotNode, marks: [Range<Int>] = []) -> AttributedString {
    RowText.string(of: node, tags: [:], marks: marks)
}

/// The text of each stretch a search marked.
private func markedText(_ a: AttributedString) -> [String] {
    a.runs.filter { $0.backgroundColor != nil }.map { String(a[$0.range].characters) }
}

@Test func aSentencesFormulaDrawsItsValue() throws {
    let node = try sentence(worked)
    #expect(node.runs?[1].formula == SnapshotFormula(name: nil, value: "800", error: nil))
    #expect(String(drawn(node).characters) == "Rent is 800 a month")
    // The title stays the formula as plain text, for the search.
    #expect(node.title == "Rent is {=Monthly-165} a month")
}

@Test func aSentencesFormulaInErrorDrawsItsTokenInTheDangerInk() throws {
    let node = try sentence("""
    [{"t":"text","s":"Each "},{"t":"text","s":"{=Monthly/0}","formula":{"error":{"token":"#DIV/0!","words":"This formula divides by zero."}}}]
    """)
    let a = drawn(node)
    #expect(String(a.characters) == "Each #DIV/0!")
    let token = try #require(a.runs.first { String(a[$0.range].characters) == "#DIV/0!" })
    #expect(token.foregroundColor == Ink.danger)
}

@Test func aSentencesFormulaStillWorkedOutDrawsItsText() throws {
    let node = try sentence("""
    [{"t":"text","s":"Rent is "},{"t":"text","s":"{=Monthly-165}","formula":{}}]
    """)
    #expect(node.runs?[1].formula == SnapshotFormula(name: nil, value: nil, error: nil))
    #expect(String(drawn(node).characters) == "Rent is {=Monthly-165}")
}

@Test func aMarkInsideASentencesFormulaMarksItsWholeValue() throws {
    let node = try sentence(worked)
    // "Monthly" inside the formula's text, at 10..<17.
    #expect(markedText(drawn(node, marks: [10..<17])) == ["800"])
    // A mark in the words around it marks those letters alone.
    #expect(markedText(drawn(node, marks: [0..<4])) == ["Rent"])
    #expect(markedText(drawn(node, marks: [25..<30])) == ["month"])
}

@Test func aSearchsCutNeverSplitsASentencesFormula() throws {
    let lead = "A long line of words about the house and the garden and the shed, "
    let formula = "{=Monthly*12+Spare parts}"
    let node = try sentence("""
    [{"t":"text","s":"\(lead)"},{"t":"text","s":"\(formula)","formula":{"value":"11\\u202f600"}},{"t":"text","s":" for the harbour"}]
    """)
    let ranges = SearchWords.matchRanges(node.title, "harbour", [])
    let from = lead.utf16.count
    let to = from + formula.utf16.count
    let start = MatchLine.start(node.title, "harbour", ranges, line: 60, before: 16)
    #expect(start > from && start < to)
    let cut = MatchLine.cut(node, query: "harbour", ranges: ranges, line: 60, before: 16)
    #expect(cut <= from || cut >= to)
}

// The bullet is the Mac's f(x) at 12/20 in the 16 pt box (D144): its ink stays
// inside the halo's disc and scales with the box.
@Test func theFormulaBulletsInkSitsInsideTheHalosDisc() {
    for side in [16.0, 20.0, 32.0] as [CGFloat] {
        let ink = FormulaGlyph().path(in: CGRect(x: 0, y: 0, width: side, height: side)).boundingRect
        let unit = side / 16
        #expect(ink.minX >= 2 * unit && ink.minY >= 2 * unit)
        #expect(ink.maxX <= 14 * unit && ink.maxY <= 14 * unit)
        // The glyph is 12 units tall in the 16 box, less its drawing's own margin.
        #expect(ink.height > 9 * unit)
        // Level with the line's middle: the 24 drawing's ink stands within half a point of the box's.
        #expect(abs(ink.midY - 8 * unit) < 0.5 * unit)
    }
}
