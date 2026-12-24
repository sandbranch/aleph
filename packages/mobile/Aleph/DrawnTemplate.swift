import Foundation

/// The Template rows a Calendar day draws from no block, as the Mac draws them (backlog #1586,
/// docs/plans/calendar-tags.md, part 5). The tag Settings › Calendar chooses for every day gives
/// each day the rows of its Template, and of the Templates of the tags it extends. The Mac draws
/// a row the day holds no copy of and hasn't deleted, where its copy would stand, and writes it
/// only when it's changed (`drawnTemplateOf`). The phone draws the same rows from the snapshot
/// (`calendarTags`, a copy's `templateSource`, a day's `templateDeleted`, a list's `hiddenRows`), read only, each as its
/// copy would read. The rule is docs/formats/snapshot-and-captures.md, A day's Template rows.
nonisolated enum DrawnTemplate {
    /// A Template row that copies, and the rows under it that do.
    struct Seed: Sendable, Equatable {
        let id: String
        let under: [Seed]
    }

    /// A row of a list a day shows: one the snapshot holds, or one the day draws.
    enum Entry: Sendable {
        case held(Row)
        case drawn(Seed)
    }

    /// What a day draws, list by list.
    struct Plan: Sendable, Equatable {
        /// The key of the day's own list: its node's id, or `unheld(_:)` for a day the snapshot holds no node for.
        let day: String
        /// Each list's runs of drawn rows, by the list's node id, in the order they were drawn.
        var runs: [String: [Run]] = [:]

        /// Template rows drawn together: right after the copy of the Template row before them, or at the
        /// start of the list when no copy comes before them.
        struct Run: Sendable, Equatable {
            let after: String?
            let seeds: [Seed]
        }

        /// `held`, the rows a list shows, with the rows the day draws in it. Each run goes right after its
        /// copy, and a run at the start goes ahead of those drawn before it, as each Template's copies go
        /// ahead of the rows the list held when it was copied. A list a view orders shows the drawn rows
        /// first, in the order they were drawn, as the Mac's does. A run whose copy the list doesn't show
        /// (its filter leaves it out) ends the list.
        func entries(of list: String, held: [Row], ordered: Bool) -> [Entry] {
            let mine = runs[list] ?? []
            if mine.isEmpty { return held.map(Entry.held) }
            let drawn = { (runs: [Run]) in runs.flatMap { $0.seeds.map(Entry.drawn) } }
            if ordered { return drawn(mine) + held.map(Entry.held) }
            var out = drawn(Array(mine.filter { $0.after == nil }.reversed()))
            var placed: Set<String> = []
            for row in held {
                out.append(.held(row))
                if placed.insert(row.id).inserted { out += drawn(mine.filter { $0.after == row.id }) }
            }
            return out + drawn(mine.filter { $0.after.map { !placed.contains($0) } == true })
        }

        /// Whether the day draws a row in `list`.
        func draws(in list: String) -> Bool {
            runs[list]?.isEmpty == false
        }
    }

    /// What VoiceOver hints on a drawn row, which opens nothing.
    static let hint = "From the day’s Template"

    /// The key a day the snapshot holds no node for takes for its own list.
    static func unheld(_ day: String) -> String { "day:\(day)" }

    /// What the day `day` (`2026-10-20`) draws, or nil when it draws nothing: its level gives no tag, it
    /// carries the tag as its own (its copies are made), or it holds a copy of every row or deleted it.
    static func plan(day: String, in s: GraphSnapshot) -> Plan? {
        guard let tag = s.calendarTags?.day, s.tags[tag] != nil else { return nil }
        let id = s.days[day]
        let node = id.flatMap { s.nodes[$0] }
        if node?.tags?.contains(tag) == true { return nil }
        let keptOut = Set(node?.templateDeleted ?? [])
        var plan = Plan(day: id ?? unheld(day))
        for name in lineage(of: tag, in: s) {
            guard let holder = s.tags[name].flatMap({ s.nodes[$0.id] }),
                  let template = holder.rows?.first(where: { s.nodes[$0.id]?.kind == "template" }) else { continue }
            // Level by level down the Template's rows: a row with a copy has its own rows matched against the copy's.
            var level: [(list: String, rows: [Seed])] = [(plan.day, seeds(under: template.id, in: s))]
            while !level.isEmpty {
                var next: [(list: String, rows: [Seed])] = []
                for (list, rows) in level {
                    let listNode = list == plan.day ? node : s.nodes[list]
                    let held = listNode?.rows ?? []
                    let hidden = listNode?.hiddenRows ?? []
                    var after: String?
                    var run: [Seed] = []
                    func place() {
                        guard !run.isEmpty else { return }
                        plan.runs[list, default: []].append(Plan.Run(after: after, seeds: run))
                        run = []
                    }
                    for row in rows {
                        guard let copy = held.first(where: { s.nodes[$0.id]?.templateSource == row.id }) else {
                            // A copy the list's view hides (a ticked task on a day that hides done tasks) is a copy
                            // still: neither drawn nor shown, and the rows around it go where they would without it.
                            if hidden.contains(where: { s.nodes[$0]?.templateSource == row.id }) { continue }
                            // A row deleted from the day draws no more, nor the rows under it, at any depth.
                            if !keptOut.contains(row.id) { run.append(row) }
                            continue
                        }
                        place()
                        after = copy.id
                        if !row.under.isEmpty { next.append((copy.id, row.under)) }
                    }
                    place()
                }
                level = next
            }
        }
        return plan.runs.isEmpty ? nil : plan
    }

    /// The kinds of row that hold the Template, never its content.
    private static let containers: Set<String> = ["fields", "template", "options"]

    /// The rows under `id` that copy, each with the rows under it that do: no field's definition, no
    /// container, and no row without text but a search, which its query names (`readSource`). A row met
    /// again on its own path stops there.
    static func seeds(under id: String, in s: GraphSnapshot, path: Set<String> = []) -> [Seed] {
        (s.nodes[id]?.rows ?? []).compactMap { row in
            guard let n = s.nodes[row.id], s.fields[row.id] == nil, !containers.contains(n.kind ?? ""),
                  !n.title.isEmpty || n.kind == "search", !path.contains(row.id) else { return nil }
            return Seed(id: row.id, under: seeds(under: row.id, in: s, path: path.union([id])))
        }
    }

    /// A tag and the tags it extends, farthest first, each once at its nearest; tags at one distance in
    /// the order they were met, which follows each tag's own list (`lineageOf`).
    static func lineage(of tag: String, in s: GraphSnapshot) -> [String] {
        var met: [(tag: String, depth: Int)] = [(tag, 0)]
        var seen: Set<String> = [tag]
        var i = 0
        while i < met.count {
            let (at, depth) = met[i]
            i += 1
            for up in s.tags[at]?.extends ?? [] where s.tags[up] != nil && !seen.contains(up) {
                seen.insert(up)
                met.append((up, depth + 1))
            }
        }
        return met.enumerated()
            .sorted { a, b in a.element.depth != b.element.depth ? a.element.depth > b.element.depth : a.offset < b.offset }
            .map { $0.element.tag }
    }

    /// The kinds a copy takes (`COPIED_KINDS`); a row of any other kind copies as plain text.
    private static let copied: Set<String> = ["code", "quote", "search", "trail", "formula"]

    /// A drawn row as its copy reads: the Template row's text, its kind where a copy takes it, and a code
    /// block's language. No task, note, tag, field, icon or view, which a copy takes none of. A formula
    /// shows as typed, since its value is worked out for the Template.
    static func asCopy(_ n: SnapshotNode) -> SnapshotNode {
        let kind = n.kind.flatMap { copied.contains($0) ? $0 : nil }
        var copy = SnapshotNode(
            title: n.title, runs: n.runs, kind: kind, note: nil, task: nil, closedAt: nil, created: n.created, updated: n.updated,
            tags: nil, aliases: nil, fields: nil, rows: nil, results: nil, orphan: nil
        )
        copy.codeLanguage = kind == "code" ? n.codeLanguage : nil
        return copy
    }

    /// Whether a list's view orders its rows (a sort, a group, or fields shown at each row's end): the Mac
    /// then shows the drawn rows first.
    static func ordered(_ view: SnapshotView?) -> Bool {
        view?.sort != nil || view?.group != nil || view?.show?.isEmpty == false
    }

    /// Whether a drawn row has rows under it to open: a drawn search shows no results, as a search not yet run.
    static func holds(_ seed: Seed, in s: GraphSnapshot) -> Bool {
        !seed.under.isEmpty && s.nodes[seed.id]?.kind != "search"
    }
}
