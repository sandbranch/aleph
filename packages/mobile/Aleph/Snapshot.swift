import Foundation

// The graph as the desktop writes it, `.aleph/snapshot.json` (M2). The
// contract is `packages/shared/src/types/snapshot.ts`; these structs follow
// it by hand. The phone never reads the org file. Each struct's keys are read
// in `SnapshotDecoding.swift`, which says what the phone does with a key or a
// word it doesn't know: a property added here gets its key read there.

/// The snapshot's place in the workspace folder.
nonisolated let snapshotPath = ".aleph/snapshot.json"

/// The marker beside it while the desktop writes no snapshot (EA15b part 13):
/// the workspace has grown past the blocks the phone reads, until M6.
nonisolated let snapshotStoppedPath = ".aleph/snapshot-stopped.json"

/// What the marker holds: when the desktop wrote it, the workspace's blocks
/// then, and the limit they passed. `SnapshotStopped` in the contract.
nonisolated struct SnapshotStopped: Decodable, Sendable, Equatable {
    let version: Int
    let writtenAt: Double
    let blocks: Int
    let limit: Int
}

nonisolated struct GraphSnapshot: Decodable, Sendable {
    /// The format's version, the one the phone knows (`knownVersion`); a reader refuses another.
    let version: Int
    /// When it was written, in ms.
    let writtenAt: Double
    /// The org file it was built from, its SHA-256.
    let orgSha256: String
    /// The org file its search results were run on.
    let resultsSha256: String
    let roots: Roots
    /// Each calendar day's id by its date, `2026-10-20`.
    let days: [String: String]
    /// Each tag by its name, in Org form.
    let tags: [String: Tag]
    /// Each field by its definition's id.
    let fields: [String: Field]
    let nodes: [String: SnapshotNode]
    /// Each site's icon by its site (its host, `www.` off), a data URL, for
    /// the sites whose previews show on the Mac; drawn before the site's links.
    /// Left out by a snapshot written before them.
    var siteIcons: [String: String]? = nil
    /// The page behind each web address the Mac shows a card for, by the
    /// address as the rows' web runs name it (backlog #1772): drawn as a card
    /// under each row holding it. Left out by a snapshot written before them.
    var linkPreviews: [String: LinkPreview]? = nil
    /// The tag each Calendar level gives its nodes, by name (backlog #1586): a day draws its
    /// level's tag's Template rows (`DrawnTemplate.swift`). Left out by a snapshot written before it,
    /// and then a day draws none.
    var calendarTags: CalendarTags? = nil
}

/// The tag each Calendar level gives, by name, a key of `tags`; a level with none is nil.
/// `SnapshotCalendarTags` in the contract.
nonisolated struct CalendarTags: Decodable, Sendable, Equatable {
    var year: String? = nil
    var month: String? = nil
    var day: String? = nil
}

/// A web page as its card shows it on the Mac: its title, its site's own name
/// and its picture. A card with no title is a page behind a sign-in, shown by
/// its address. `SnapshotLinkPreview` in the contract.
nonisolated struct LinkPreview: Decodable, Sendable, Equatable {
    var title: String? = nil
    /// The site's own name (`og:site_name`); the card shows the address's host when there is none.
    var siteName: String? = nil
    /// The page's picture, a copy the Mac shrank to the card's size: its path in the folder,
    /// `.aleph/link-pictures/` and a file name (backlog #1788). Left out by a snapshot written before it.
    var picture: String? = nil
}

nonisolated struct Roots: Decodable, Sendable {
    let home: String
    let library: String
    let calendar: String
    let tags: String
    /// The pins in the sidebar's order.
    let pinned: [String]
}

nonisolated struct Tag: Decodable, Sendable {
    let id: String
    let color: String?
    let extends: [String]?
    /// The fields a node carrying it has, the inherited first, each with its Required (backlog #1774).
    /// Missing in a snapshot from before them.
    var fields: [TagField]? = nil
}

/// A field a tag gives the nodes carrying it: `required` when its nearest binding marks it so,
/// never on a field Aleph or a formula fills in.
nonisolated struct TagField: Decodable, Sendable, Equatable {
    let field: String
    var required: Bool? = nil
}

nonisolated struct Field: Decodable, Sendable {
    let name: String
    /// `free`, `number`, `date` or `boolean`: a type the phone doesn't know reads as `free`.
    let type: String
    let multi: Bool
    /// A Date field's choice of what its cell shows: `day`, `time` or `both`. Missing in a snapshot from before it, which reads as both.
    var dateShow: String? = nil
    /// What Aleph fills a Date field in with, from the node's own times: `created`, `edited` or `done` (backlog #1774).
    var setBy: String? = nil
    /// The name as the Mac's Properties table draws it, title-cased (backlog #1899). Missing in a snapshot from before it, which reads as `name`.
    var label: String? = nil
    /// The name the Properties table shows: the Mac's `label`, else the stored name.
    var shownName: String { label ?? name }
}

/// A live block the outline reaches, or a field's value.
///
/// A heavy workspace holds 400,000 of these, each a value in `GraphSnapshot.nodes`, so a node keeps inline
/// only what most nodes carry, in 80 bytes (backlog #1812): its text, runs, times, tags, fields and rows, and
/// its kind and task as a byte each. The keys some nodes carry live in a box, `More`, and the keys fewer nodes
/// carry in a box inside it, `Rest`: a node allocates neither when it has none of their keys. Inline, every
/// key cost every node its bytes, 536 a node in all. Every key reads and writes as a property of its own name.
nonisolated struct SnapshotNode: Sendable {
    /// What a node holds inline. Its properties and `More`'s are the node's keys (`customMirror`).
    nonisolated struct Inline: Sendable {
        /// Its text as plain text.
        let title: String
        /// Its text as runs, only when it holds markup.
        let runs: [SnapshotRun]?
        let created: Double
        let updated: Double
        /// By name, in Org form.
        let tags: [String]?
        /// The fields holding a value: each value a node's id, or its text when it has none.
        let fields: [FieldValues]?
        /// The rows under it as the desktop lists them.
        let rows: [Row]?
        let kind: KindCode
        let task: TaskCode
        let orphan: Bool?
    }

    /// `search`, `code`, `quote`, `trail`, `formula`, `options`, `fields` or `template`, as a byte: the kinds
    /// the format lists, and any other reads as none.
    nonisolated enum KindCode: UInt8, Sendable, CaseIterable {
        case none, search, code, quote, trail, formula, options, fields, template

        init(_ name: String?) {
            self = name.flatMap { n in Self.allCases.first { $0.name == n } } ?? .none
        }

        var name: String? {
            switch self {
            case .none: nil
            case .search: "search"
            case .code: "code"
            case .quote: "quote"
            case .trail: "trail"
            case .formula: "formula"
            case .options: "options"
            case .fields: "fields"
            case .template: "template"
            }
        }
    }

    /// A task's state as a byte: `todo`, `done`, or another word the snapshot gave, kept in `More`.
    nonisolated enum TaskCode: UInt8, Sendable {
        case none, todo, done, other
    }

    /// Keys some nodes carry, boxed together: a note, a done task's time, where it was made, a Date value's
    /// stamp. The keys fewer nodes carry are one box further down, in `Rest`.
    nonisolated struct More: Sendable {
        var note: String? = nil
        /// When a done task was ticked, in ms.
        var closedAt: Double? = nil
        /// Where it was made, a place's id, when the place is in the snapshot.
        var madeAt: String? = nil
        /// A Date value's value string (`2026-10-08T14:00`), when its whole text is one stamp; `title` is its label with the day and the time.
        var date: String? = nil
        /// A task's state other than `todo` and `done`, as the snapshot or a capture gave it.
        var otherTask: String? = nil
        /// The keys few nodes carry.
        var rest: Boxed<Rest>? = nil
    }

    /// The keys few nodes carry.
    nonisolated struct Rest: Sendable {
        var aliases: [String]? = nil
        /// A search node's results, in its order. On a formula whose value is a list of
        /// nodes (FX6), the list's first nodes, drawn under the rows typed there.
        var results: [String]? = nil
        /// Its places outside the Library and Favorites, each its parent's id, the oldest first: written for a node
        /// with two or more, or with one its list's rows leave out, which a page's "Cloned in" reads (backlog #1801).
        /// Without it, its places are the rows holding it.
        var places: [String]? = nil
        /// A place's latitude and longitude, in degrees: a place whose page lists Made here, as the Mac's does (backlog #1801).
        var coordinates: [Double]? = nil
        /// Its list's filter, run by the Mac: the rows under it show only where it names them.
        var filter: SnapshotFilter? = nil
        /// A formula row's result as the Mac worked it out (FX2); the phone works out none.
        var formula: SnapshotFormula? = nil
        /// Its icon, an emoji, and its page's cover, a picture's path in the folder
        /// (`assets/<file>`): none on a node that takes neither
        /// (docs/plans/page-icons-and-covers.md, part 5).
        var icon: String? = nil
        var cover: String? = nil
        /// How its rows lay out when not as the outline (`:LAYOUT:`): the phone reads
        /// `document` as the desktop does and draws any other layout as the outline
        /// (docs/plans/document-view.md, part 5).
        var layout: String? = nil
        /// The tags a Calendar level gives it, which show no chip; their fields come before its `tags`' (backlog #1774).
        var implied: [String]? = nil
        /// The fields its tags give that × took off it: while one holds no value, it shows nowhere.
        var hidden: [String]? = nil
        /// Its list's view, a search's or a plain list's: what each row shows besides its text, its groups' headings, and what the view chip names (backlog #1778, #1803).
        var view: SnapshotView? = nil
        /// A code block's language as the Mac colours it, a highlight.js id (`python`); none when its header names none the Mac colours (backlog #1781).
        var codeLanguage: String? = nil
        /// What a node laid out as Cards draws on each card besides its text, as the Mac worked it out (backlog #1773).
        var cards: SnapshotCards? = nil
        /// On a copy of a Template row, that row's id (`:TEMPLATE_SOURCE:`): a day holding the copy draws no row for it (backlog #1586).
        var templateSource: String? = nil
        /// The Template rows taken out of it (`:TEMPLATE_DELETED:`), by id: a day draws none of them, nor the rows under them.
        var templateDeleted: [String]? = nil
        /// The rows under it its view leaves out of `rows` (done tasks while it hides them), in the file's order: never
        /// shown, and a day's Template rows count a hidden copy as a copy (backlog #1586).
        var hiddenRows: [String]? = nil
        /// On a search node, what its search looks for, one sentence of plain words the Mac makes (backlog #1826).
        var searchLine: String? = nil
    }

    private(set) var inline: Inline
    private var more: Boxed<More>?

    init(
        title: String, runs: [SnapshotRun]?, kind: String?, note: String?, task: String?, closedAt: Double?,
        created: Double, updated: Double, tags: [String]?, aliases: [String]?, fields: [FieldValues]?, rows: [Row]?,
        results: [String]?, orphan: Bool?, madeAt: String? = nil, places: [String]? = nil, coordinates: [Double]? = nil,
        filter: SnapshotFilter? = nil, formula: SnapshotFormula? = nil, icon: String? = nil, cover: String? = nil,
        layout: String? = nil, date: String? = nil, implied: [String]? = nil, hidden: [String]? = nil,
        view: SnapshotView? = nil, codeLanguage: String? = nil, cards: SnapshotCards? = nil, templateSource: String? = nil,
        templateDeleted: [String]? = nil, hiddenRows: [String]? = nil
    ) {
        let rest = Rest(
            aliases: aliases, results: results, places: places, coordinates: coordinates, filter: filter, formula: formula,
            icon: icon, cover: cover, layout: layout, implied: implied, hidden: hidden, view: view, codeLanguage: codeLanguage,
            cards: cards, templateSource: templateSource, templateDeleted: templateDeleted, hiddenRows: hiddenRows
        )
        self.init(
            Inline(
                title: title, runs: runs, created: created, updated: updated, tags: tags, fields: fields, rows: rows,
                kind: KindCode(kind), task: Self.taskCode(task), orphan: orphan
            ),
            more: More(
                note: note, closedAt: closedAt, madeAt: madeAt, date: date,
                otherTask: Self.taskCode(task) == .other ? task : nil, rest: rest.isEmpty ? nil : Boxed(rest)
            )
        )
    }

    /// A node of `inline` and `more`, the box left out when `more` holds nothing.
    init(_ inline: Inline, more: More) {
        self.inline = inline
        self.more = more.isEmpty ? nil : Boxed(more)
    }

    static func taskCode(_ task: String?) -> TaskCode {
        switch task {
        case nil: .none
        case "todo": .todo
        case "done": .done
        default: .other
        }
    }

    // The keys, each as the property it always was.

    var title: String { inline.title }
    var runs: [SnapshotRun]? { inline.runs }
    /// A kind the phone doesn't know reads as none, and the node draws as a plain one.
    var kind: String? { inline.kind.name }
    var note: String? { more?.value.note }
    /// `todo` or `done`.
    var task: String? {
        switch inline.task {
        case .none: nil
        case .todo: "todo"
        case .done: "done"
        case .other: more?.value.otherTask
        }
    }
    var closedAt: Double? { more?.value.closedAt }
    var created: Double { inline.created }
    var updated: Double { inline.updated }
    var tags: [String]? { inline.tags }
    var aliases: [String]? { more?.value.rest?.value.aliases }
    var fields: [FieldValues]? { inline.fields }
    var rows: [Row]? { inline.rows }
    var results: [String]? { more?.value.rest?.value.results }
    var orphan: Bool? { inline.orphan }

    /// A key of `More`, read and written in place: a write makes a box of its own, since other nodes may share it.
    private subscript<T>(more key: WritableKeyPath<More, T>) -> T {
        get { (more?.value ?? More())[keyPath: key] }
        set {
            var next = more?.value ?? More()
            next[keyPath: key] = newValue
            more = next.isEmpty ? nil : Boxed(next)
        }
    }

    /// A key of `Rest`, the same way, one box down.
    private subscript<T>(rest key: WritableKeyPath<Rest, T>) -> T {
        get { (more?.value.rest?.value ?? Rest())[keyPath: key] }
        set {
            var next = more?.value.rest?.value ?? Rest()
            next[keyPath: key] = newValue
            self[more: \.rest] = next.isEmpty ? nil : Boxed(next)
        }
    }

    var madeAt: String? { get { self[more: \.madeAt] } set { self[more: \.madeAt] = newValue } }
    var date: String? { get { self[more: \.date] } set { self[more: \.date] = newValue } }
    var places: [String]? { get { self[rest: \.places] } set { self[rest: \.places] = newValue } }
    var coordinates: [Double]? { get { self[rest: \.coordinates] } set { self[rest: \.coordinates] = newValue } }
    var filter: SnapshotFilter? { get { self[rest: \.filter] } set { self[rest: \.filter] = newValue } }
    var formula: SnapshotFormula? { get { self[rest: \.formula] } set { self[rest: \.formula] = newValue } }
    var icon: String? { get { self[rest: \.icon] } set { self[rest: \.icon] = newValue } }
    var cover: String? { get { self[rest: \.cover] } set { self[rest: \.cover] = newValue } }
    var layout: String? { get { self[rest: \.layout] } set { self[rest: \.layout] = newValue } }
    var implied: [String]? { get { self[rest: \.implied] } set { self[rest: \.implied] = newValue } }
    var hidden: [String]? { get { self[rest: \.hidden] } set { self[rest: \.hidden] = newValue } }
    var view: SnapshotView? { get { self[rest: \.view] } set { self[rest: \.view] = newValue } }
    var codeLanguage: String? { get { self[rest: \.codeLanguage] } set { self[rest: \.codeLanguage] = newValue } }
    var cards: SnapshotCards? { get { self[rest: \.cards] } set { self[rest: \.cards] = newValue } }
    var templateSource: String? { get { self[rest: \.templateSource] } set { self[rest: \.templateSource] = newValue } }
    var templateDeleted: [String]? { get { self[rest: \.templateDeleted] } set { self[rest: \.templateDeleted] = newValue } }
    var hiddenRows: [String]? { get { self[rest: \.hiddenRows] } set { self[rest: \.hiddenRows] = newValue } }
    var searchLine: String? { get { self[rest: \.searchLine] } set { self[rest: \.searchLine] = newValue } }
}

nonisolated extension SnapshotNode.More {
    /// Holds none of the keys: a node with nothing more allocates no box.
    var isEmpty: Bool {
        note == nil && closedAt == nil && madeAt == nil && date == nil && otherTask == nil && rest == nil
    }
}

nonisolated extension SnapshotNode.Rest {
    /// Holds none of the keys.
    var isEmpty: Bool {
        aliases == nil && results == nil && places == nil && coordinates == nil && filter == nil && formula == nil
            && icon == nil && cover == nil && layout == nil && implied == nil && hidden == nil && view == nil
            && codeLanguage == nil && cards == nil && templateSource == nil && templateDeleted == nil && hiddenRows == nil
            && searchLine == nil
    }
}

/// The node's keys as its properties, inline and boxed alike, with their values: what Mirror shows, and what
/// `ReadTests` holds against `CodingKeys`. A task's other word is the `task` key's, never a key of its own.
nonisolated extension SnapshotNode: CustomReflectable {
    var customMirror: Mirror {
        let inline = Mirror(reflecting: self.inline).children.map { child -> Mirror.Child in
            switch child.label {
            case "kind": (label: "kind", value: kind as Any)
            case "task": (label: "task", value: task as Any)
            default: child
            }
        }
        let more = Mirror(reflecting: self.more?.value ?? More()).children.filter { $0.label != "otherTask" && $0.label != "rest" }
        let rest = Mirror(reflecting: self.more?.value.rest?.value ?? Rest()).children
        return Mirror(self, children: inline + more + rest, displayStyle: .struct)
    }
}

/// A value held once on the heap, for a struct's rarely used keys: copied by reference, never written.
nonisolated final class Boxed<Value: Sendable>: Sendable {
    let value: Value
    init(_ value: Value) { self.value = value }
}

/// The pictures and fields of a Cards list's cards, each by the id of a row the node holds
/// (its `results` on a search node). `SnapshotCards` in the contract.
nonisolated struct SnapshotCards: Decodable, Sendable, Equatable {
    /// The pictures show whole in their band, not cropped to fill it.
    var fit: Bool? = nil
    /// A card's picture, its path in the folder; a card with none draws no band.
    var pictures: [String: String]? = nil
    /// A card's fields, the ids of those it shows in order.
    var fields: [String: [String]]? = nil
}

/// A list's view as its drawer keeps it (`:SORT:`, `:GROUP:`, `:FILTER:`, `:SHOW:`).
/// The Mac has already sorted, grouped and filtered the rows, or a search's results, by it. Each field by its
/// definition's id. `SnapshotView` in the contract.
nonisolated struct SnapshotView: Decodable, Sendable, Equatable {
    /// What the results are sorted by: `text`, `created`, `edited`, or `field` and the field.
    var sort: Sort? = nil
    /// The field the results are grouped by.
    var group: String? = nil
    /// Done tasks are left out of the results.
    var hideDone: Bool? = nil
    /// The fields each result shows at its line's end, when the view names them; nil for the default, the sort's field.
    var show: [String]? = nil
    /// Each result shows its path above it.
    var paths: Bool? = nil
    /// The rows show their numbers, and the rows under those carry on from them (backlog #145).
    var numbered: Bool? = nil

    nonisolated struct Sort: Decodable, Sendable, Equatable {
        let by: String
        var field: String? = nil
        var desc: Bool? = nil
    }
}

/// A formula row's result as it shows at rest: its name when it has one, and
/// its value as the Mac shows it, or an error's token and the words saying why.
/// A formula in a sentence (`SnapshotRun.formula`) has no name.
///
/// A formula whose value is a list (FX6, docs/plans/fx6-nodes-and-lists.md D30)
/// has the list in words as its `value`. A list of plain values has its first
/// items here, each as the Mac shows it; a list of nodes has them in the node's
/// `results`. `more` counts the items the snapshot leaves out. Both are `var`s
/// with a default, so the memberwise init the tests call still compiles.
nonisolated struct SnapshotFormula: Decodable, Sendable, Equatable {
    let name: String?
    let value: String?
    let error: FormulaError?
    var items: [String]? = nil
    var more: Int? = nil
    /// The nodes the formula's text links to, in its order, each once (backlog #1838): a formula row has no runs.
    var links: [String]? = nil

    nonisolated struct FormulaError: Decodable, Sendable, Equatable {
        let token: String
        let words: String
    }
}

/// A filtered list as the Mac shows it: the rows its filter matches, each under its parents.
nonisolated struct SnapshotFilter: Decodable, Sendable, Equatable {
    /// The rows under the list its filter matches, of `total`, every row under it: "3 of 12".
    let matched: Int
    let total: Int
    /// The nodes of the rows each node under the list shows, by its id.
    let shown: [String: [String]]
    /// The filter picks the list's own rows alone, and the rows under each show whole:
    /// the Library's (docs/plans/library-filter.md). A `var` with a default, so the
    /// memberwise init the tests call still compiles.
    var ownRows: Bool? = nil
}

nonisolated struct FieldValues: Decodable, Sendable {
    let field: String
    let values: [String]
    /// The heading this node is listed under on the page of a node a value names (backlog #1801): its tag's
    /// heading for the field, the field's inverse name, or `Parts`. None where it lists under "Appears as".
    var section: String? = nil
}

nonisolated struct Row: Decodable, Sendable {
    let id: String
    let clone: Bool?
}

/// A stretch of a row's text: plain, inline code, or a link, with its emphasis.
/// A run of a kind the phone doesn't know reads as text, its `s` drawn plain.
/// `s` and `t` are required, and so is a link's `id`, a web run's `href` and a
/// file's `path`: a run missing one fails, and its node keeps its `title`.
nonisolated struct SnapshotRun: Decodable, Sendable {
    enum Kind: Sendable, Equatable {
        case text
        case code
        case link(id: String)
        case web(href: String)
        case file(path: String)
    }

    let s: String
    /// `bold`, `italic`, `underline`, `strike`, `highlight`.
    let em: [String]?
    let kind: Kind
    /// The formula, boxed: few runs hold one, and inline it would triple every run's size (backlog #1812).
    private let boxedFormula: Boxed<SnapshotFormula>?

    /// On a text run, a formula in a sentence as the Mac worked it out (FX5,
    /// docs/plans/fx5-formulas-in-a-sentence.md 2.17): its value, or its
    /// error's token and words, or neither while it is being worked out. The
    /// node's struct with no name. `s` is then the formula as plain text.
    var formula: SnapshotFormula? { boxedFormula?.value }

    init(s: String, em: [String]?, kind: Kind, formula: SnapshotFormula?) {
        self.s = s
        self.em = em
        self.kind = kind
        boxedFormula = formula.map(Boxed.init)
    }
}
