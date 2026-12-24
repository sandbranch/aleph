import Foundation

/// A page's relations as the Mac lists them under its outline (backlog #1801): its groups in the Mac's order,
/// each titled as the Mac heads it, each left out when it lists nothing. The Mac's rules live in `references.ts`,
/// `holders.ts`, `tagged-window.ts` and `place-pins.ts`; each group below names the one it follows.
///
/// Built once a snapshot inside `Derived.of`, so a page asks for its groups (`groups(of:cameThrough:)`) without
/// walking the snapshot: the work a page does is the "Cloned in" of one node and, on a day, its dated values.
/// Unlinked mentions come from the search index (`SearchIndex.unlinked(of:in:)`), off the main thread, and the
/// page adds them last; the Clippings, which the phone doesn't list, are not here.
nonisolated struct RelationIndex: Sendable {
    /// A row a group lists: its node, and for "Mentioned in", which lists a row once a place, the place it is
    /// listed at, its parent's id. Nil where the group lists the node once, where it lives.
    struct Entry: Sendable, Hashable {
        let node: String
        var place: String? = nil
    }

    enum Kind: Sendable, Equatable {
        case madeHere, named, tagged, mentioned, cloned, appearsAs, usedBy, heldBy, extendedBy, unlinked
    }

    /// The title of the group `SearchIndex.unlinked(of:in:)` gives, which a page adds last when it lands.
    static let unlinkedTitle = "Unlinked mentions"

    /// One of a page's groups: its title, the kind of group it is, and its rows in the Mac's order.
    struct Group: Sendable, Equatable {
        let title: String
        let kind: Kind
        let entries: [Entry]

        /// The group's own name on its page: a section an inverse name gives may take another group's title.
        var key: String { "\(kind):\(title)" }
    }

    /// The holders a field's name gathers on a page's "Appears as": the field's name, and the holders in order.
    struct Gathered: Sendable, Equatable {
        let key: String
        var holders: [String]
    }

    /// Root, Favorites and the Properties anchor, the desktop's constants.
    static let rootId = SearchIndex.rootId
    static let favoritesId = SearchIndex.favoritesId
    static let propertiesId = "00000000-0000-0000-0000-000000000005"

    static let empty = RelationIndex()

    private var nodes: [String: SnapshotNode] = [:]
    private var fields: [String: Field] = [:]
    private var library = ""
    /// Each node's parents: the nodes whose rows hold it, search nodes aside (`NodeTable`).
    private var table: NodeTable = .empty
    private var tagOf: [String: String] = [:]
    private var dayOf: [String: String] = [:]
    private var dated: DatedIndex = .empty

    /// A place's Made here: the notes made there, newest first.
    private(set) var madeHere: [String: [String]] = [:]
    /// The sections an inverse name gives, by the node a value names: each section's heading and its holders.
    private(set) var named: [String: [Gathered]] = [:]
    /// Each tag's carriers, by its name, as "Tagged with this" lists them.
    private(set) var tagged: [String: [String]] = [:]
    /// "Mentioned in", by the node linked: a row once a place, newest edit first.
    private(set) var mentioned: [String: [Entry]] = [:]
    /// "Appears as", by the node a value names or mentions: a group a field's name, in code-point order.
    private(set) var appears: [String: [Gathered]] = [:]
    /// "Used by tags", by field: the tags binding it themselves, by name.
    private(set) var usedBy: [String: [String]] = [:]
    /// "Held by", by field: the nodes holding it with no tag giving it, by name.
    private(set) var held: [String: [String]] = [:]
    /// "Extended by", by a tag's name: the tags extending it, in the Tags list's order.
    private(set) var extendedBy: [String: [String]] = [:]

    private init() {}

    init(_ s: GraphSnapshot, table: NodeTable, tagOf: [String: String], dayOf: [String: String], dated: DatedIndex) {
        nodes = s.nodes
        fields = s.fields
        library = s.roots.library
        self.table = table
        self.tagOf = tagOf
        self.dayOf = dayOf
        self.dated = dated

        // The nodes a field's value names: a node in no row that a value names lives in its field alone, and no
        // list shows it as a holder or a row (the Mac's `LISTED_HOLDER`).
        var values: Set<String> = []
        for node in s.nodes.values {
            for field in node.fields ?? [] { values.formUnion(field.values) }
        }
        let built = self
        let listed = { (id: String) in table.hasParents(id) || !values.contains(id) }

        mentioned = Self.mentions(in: s) { built.places(of: $0) }
        (named, appears) = Self.holders(in: s, listed: listed) { table.hasParents($0) }
        madeHere = Self.made(in: s)
        tagged = Derived.tagged(in: s)
        held = Derived.held(in: s)
        (usedBy, extendedBy) = Self.tagLists(in: s)
    }

    // MARK: A page's groups

    /// The groups `id`'s page lists, reached through `cameThrough` (the parent its path shows), in the Mac's
    /// order: Made here and the sections an inverse name gives, then Tagged with this, Mentioned in, Cloned in,
    /// each Appears as, Used by tags, Held by and Extended by.
    func groups(of id: String, cameThrough: String?) -> [Group] {
        var out: [Group] = []
        func add(_ title: String, _ kind: Kind, _ entries: [Entry]) {
            if !entries.isEmpty { out.append(Group(title: title, kind: kind, entries: entries)) }
        }
        func rows(_ ids: [String]?) -> [Entry] { (ids ?? []).map { Entry(node: $0) } }
        let tag = tagOf[id]
        add("Made here", .madeHere, rows(madeHere[id]))
        for section in named[id] ?? [] { add(section.key, .named, rows(section.holders)) }
        add("Tagged with this", .tagged, rows(tag.flatMap { tagged[$0] }))
        add("Mentioned in", .mentioned, mentioned[id] ?? [])
        add("Cloned in", .cloned, clonedIn(of: id, cameThrough: cameThrough))
        for group in appearsAs(of: id) { add(DatedIndex.heading(group.key), .appearsAs, rows(group.holders)) }
        add("Used by tags", .usedBy, rows(usedBy[id]))
        add("Held by", .heldBy, rows(held[id]))
        add("Extended by", .extendedBy, rows(tag.flatMap { extendedBy[$0] }))
        return out
    }

    /// A node's places, each its parent's id: the snapshot's `places` and its pins and Library entry when it
    /// carries them (a node placed twice or more), else the rows holding it, a list's hidden rows included, a
    /// place outside the Library first, then the oldest (the order `SearchIndex` walks a path by).
    func places(of id: String) -> [String] {
        let fromRows = table.parents(of: id) ?? []
        if let listed = nodes[id]?.places?.filter({ nodes[$0] != nil }), !listed.isEmpty {
            return listed + fromRows.filter { $0 == library || $0 == Self.favoritesId }
        }
        guard fromRows.count > 1 else { return fromRows }
        func rank(_ p: String) -> Int { p == Self.favoritesId ? 2 : p == library ? 1 : 0 }
        return fromRows.sorted { a, b in
            if rank(a) != rank(b) { return rank(a) < rank(b) }
            let ca = nodes[a]?.created ?? 0, cb = nodes[b]?.created ?? 0
            return ca != cb ? ca < cb : a < b
        }
    }

    /// "Cloned in" (`getBlockReferences`, part 2): the parents of the node's other places, oldest first, each
    /// once. It leaves out the place the page was reached through, Favorites' pins, the Library's entry, Root, and
    /// for a field's definition the Properties anchor and a tag's Fields, Options and Template, which
    /// "Used by tags" lists.
    func clonedIn(of id: String, cameThrough: String?) -> [Entry] {
        let definition = fields[id] != nil
        var seen: Set<String> = []
        var out: [Entry] = []
        for parent in places(of: id) {
            if parent == cameThrough || parent == Self.favoritesId || parent == library || parent == Self.rootId { continue }
            guard let node = nodes[parent] else { continue }
            if definition, parent == Self.propertiesId || ["fields", "options", "template"].contains(node.kind ?? "") { continue }
            if seen.insert(parent).inserted { out.append(Entry(node: parent)) }
        }
        return out
    }

    /// "Appears as" (`fieldGroups`): the holders no section takes, a group a field's name in code-point order,
    /// newest edit first inside each, a holder once a group. A Calendar day adds the Date values covering it.
    func appearsAs(of id: String) -> [Gathered] {
        let own = appears[id] ?? []
        guard let day = dayOf[id] else { return own }
        let covering = dated.groups(on: day)
        if covering.isEmpty { return own }
        var byKey: [String: Set<String>] = [:]
        for group in own { byKey[group.key, default: []].formUnion(group.holders) }
        for group in covering { byKey[group.name, default: []].formUnion(group.holders) }
        return byKey.keys.sorted(by: DatedIndex.precedes).map { key in
            Gathered(key: key, holders: byKey[key, default: []].sorted { a, b in
                let ua = nodes[a]?.updated ?? 0, ub = nodes[b]?.updated ?? 0
                return ua != ub ? ua > ub : a < b
            })
        }
    }

    // MARK: Built once a snapshot

    /// "Mentioned in" (`mentionsSql`): each place of a row whose text links to the node, newest edit first. It
    /// leaves out the node itself, code, a value with no row, Favorites' pins, and a row's Library entry when the
    /// row lives somewhere else.
    private static func mentions(in s: GraphSnapshot, places: (String) -> [String]) -> [String: [Entry]] {
        var sources: [String: [String]] = [:]
        for (id, node) in s.nodes where node.kind != "code" {
            // A formula's links ride in its formula: a formula row's, since it has no runs, and a sentence's (backlog #1838).
            let targets = (node.runs ?? []).flatMap { run -> [String] in
                if case .link(let target) = run.kind { return [target] }
                return run.formula?.links ?? []
            } + (node.formula?.links ?? [])
            var linked: Set<String> = []
            for target in targets where target != id && s.nodes[target] != nil && linked.insert(target).inserted {
                sources[target, default: []].append(id)
            }
        }
        return sources.mapValues { placed($0, in: s.nodes, library: s.roots.library, places: places) }
            .filter { !$0.value.isEmpty }
    }

    /// Rows as "Mentioned in" and "Unlinked mentions" list them (`LISTED_MENTION_SQL`): newest edit first, then
    /// the newer node, by its id (a UUIDv7 holds its making's time), as the Mac orders them (backlog #1820); each
    /// once a place, its pins in Favorites left out, and its Library entry too when the row lives somewhere else.
    /// A row with no place, a value, is left out.
    static func placed(_ ids: [String], in nodes: [String: SnapshotNode], library: String, places: (String) -> [String]) -> [Entry] {
        let sorted = ids.sorted { a, b in
            let ua = nodes[a]?.updated ?? 0, ub = nodes[b]?.updated ?? 0
            return ua != ub ? ua > ub : a > b
        }
        return placed(sorted: sorted, library: library, places: places)
    }

    /// `placed` of rows already in its order.
    private static func placed(sorted ids: [String], library: String, places: (String) -> [String]) -> [Entry] {
        var out: [Entry] = []
        out.reserveCapacity(ids.count)
        for source in ids {
            let all = places(source)
            // Most rows have one place, in a list, which is listed as it is.
            if all.count == 1, all[0] != library, all[0] != favoritesId {
                out.append(Entry(node: source, place: all[0]))
                continue
            }
            let outside = all.filter { $0 != library && $0 != favoritesId }
            for place in outside.isEmpty ? all.filter({ $0 == library }) : outside { out.append(Entry(node: source, place: place)) }
        }
        return out
    }

    /// Rows already newest edit first, then the newer id, as "Unlinked mentions" lists them: `placed`, with this
    /// snapshot's places.
    func placed(sorted ids: [String]) -> [Entry] {
        Self.placed(sorted: ids, library: library) { places(of: $0) }
    }

    /// A value naming or mentioning a node, as `readHolders` reads it: its field's name, its holder, the holder's
    /// last edit, the section it lists under, and its place in the holder's drawer.
    private struct Holding {
        let key: String
        let holder: String
        let updated: Double
        let section: String?
        let order: Int
    }

    /// The holders of every node a value names or mentions (`readHolders`, `namedSections`, `fieldGroups`): a value
    /// naming the node lists its holder under the section the snapshot gives it, or under "Appears as" its field's
    /// name; a value with no row whose text links to the node lists its holder under "Appears as". Both in
    /// References' order (`compareHolders`): the field's name by code point, the newest edit, the holder's id. A
    /// field Aleph or a formula fills in is read by neither, and a holder with no row of its own is left out.
    private static func holders(in s: GraphSnapshot, listed: (String) -> Bool, hasRow: (String) -> Bool) -> (named: [String: [Gathered]], appears: [String: [Gathered]]) {
        var by: [String: [Holding]] = [:]
        for (id, node) in s.nodes where listed(id) {
            for (f, field) in (node.fields ?? []).enumerated() {
                let definition = s.fields[field.field]
                if definition?.setBy != nil { continue }
                let key = definition?.name ?? field.field
                for (v, value) in field.values.enumerated() {
                    guard let valueNode = s.nodes[value] else { continue }
                    let order = f * 1_000 + v
                    by[value, default: []].append(Holding(key: key, holder: id, updated: node.updated, section: field.section, order: order))
                    // A value with no row whose text links to a node: "Directed by @Chen" holds Chen on the film's behalf.
                    guard !hasRow(value), let runs = valueNode.runs else { continue }
                    var linked: Set<String> = []
                    for run in runs {
                        if case .link(let target) = run.kind, target != value, s.nodes[target] != nil, linked.insert(target).inserted {
                            by[target, default: []].append(Holding(key: key, holder: id, updated: node.updated, section: nil, order: order))
                        }
                    }
                }
            }
        }
        var sections: [String: [Gathered]] = [:]
        var appears: [String: [Gathered]] = [:]
        for (target, list) in by {
            let sorted = list.sorted { a, b in
                if a.key != b.key { return DatedIndex.precedes(a.key, b.key) }
                if a.updated != b.updated { return a.updated > b.updated }
                if a.holder != b.holder { return a.holder < b.holder }
                return a.order < b.order
            }
            sections[target] = gather(sorted.compactMap { h in h.section.map { ($0, h.holder) } })
            appears[target] = gather(sorted.compactMap { h in h.section == nil ? (h.key, h.holder) : nil })
        }
        return (sections.filter { !$0.value.isEmpty }, appears.filter { !$0.value.isEmpty })
    }

    /// Holders under their headings, a group a heading in the order its first holder comes, a holder once a group.
    private static func gather(_ pairs: [(String, String)]) -> [Gathered] {
        var out: [Gathered] = []
        var at: [String: Int] = [:]
        var seen: [Set<String>] = []
        for (key, holder) in pairs {
            let i = at[key] ?? {
                out.append(Gathered(key: key, holders: []))
                seen.append([])
                at[key] = out.count - 1
                return out.count - 1
            }()
            if seen[i].insert(holder).inserted { out[i].holders.append(holder) }
        }
        return out
    }

    /// Each place's Made here (`madeHerePlacements`): the notes made there, newest first, then by id. Only a place
    /// with coordinates lists them, as only those are places on the Mac's map (`place-pins.ts`).
    private static func made(in s: GraphSnapshot) -> [String: [String]] {
        var made: [String: [String]] = [:]
        for (id, node) in s.nodes {
            if let place = node.madeAt, s.nodes[place]?.coordinates != nil { made[place, default: []].append(id) }
        }
        return made.mapValues { ids in
            ids.sorted { a, b in
                let ca = s.nodes[a]?.created ?? 0, cb = s.nodes[b]?.created ?? 0
                return ca != cb ? ca > cb : a < b
            }
        }
    }

    /// "Used by tags" (the tags binding a field themselves, in the rows of their own Fields, by name in code-point
    /// order) and "Extended by" (the tags whose `extends` names a tag, in the Tags list's order), each tag one
    /// the Tags list holds.
    private static func tagLists(in s: GraphSnapshot) -> (usedBy: [String: [String]], extendedBy: [String: [String]]) {
        let listed = (s.nodes[s.roots.tags]?.rows ?? []).map(\.id)
        let position = Dictionary(listed.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        var usedBy: [String: [String]] = [:]
        var extendedBy: [String: [String]] = [:]
        for (name, tag) in s.tags where position[tag.id] != nil {
            guard let node = s.nodes[tag.id] else { continue }
            for row in node.rows ?? [] {
                guard let schema = s.nodes[row.id], schema.kind == "fields" else { continue }
                for field in schema.rows ?? [] where !(usedBy[field.id]?.contains(tag.id) ?? false) {
                    usedBy[field.id, default: []].append(tag.id)
                }
            }
            if node.title.isEmpty { continue }
            for parent in Set(tag.extends ?? []) where parent != name { extendedBy[parent, default: []].append(tag.id) }
        }
        let title = { (id: String) in s.nodes[id]?.title ?? "" }
        return (
            usedBy.mapValues { $0.sorted { DatedIndex.precedes(title($0), title($1)) } },
            extendedBy.mapValues { $0.sorted { position[$0, default: 0] < position[$1, default: 0] } }
        )
    }
}
