import Foundation

// The phone's search over its copy of the graph (docs/plans/m5-phone-search.md,
// step 4): every node's words as the rule cuts them (SearchWords.swift), a
// sorted list of the distinct words each with the nodes holding it, the
// lookup the Mac's full-text index makes, and Cmd+F's order with its meaning
// half removed (`global-search.ts`). Built off the main thread at each read
// of the snapshot, keeping what a keystroke needs so it allocates nothing per
// match (decision 33); M6 builds it from the phone's store.
//
// It is built in two parts (backlog #1812). The paths (each node's parents and
// a value's holder) come with `Derived`, before Today's first frame, since a
// page's path and its "Cloned in" read them. The words come after, in slices
// side by side, while the page shows: search says it's getting ready until
// they're all built, and answers then. Each word is a number into the sorted
// vocabulary, four bytes, and an entry's words are a stretch of one array.

/// How a result answers what was typed, best first: Cmd+F's tiers.
nonisolated enum SearchTier: Int, Sendable {
    case named, exactly, inOrder, otherName, tag, everyWord, near
}

/// A node a search found, how, and the words a typo was read as.
nonisolated struct SearchResult: Sendable, Equatable {
    let id: String
    let tier: SearchTier
    let near: [String]
}

/// The results shown, and how many matched in all.
nonisolated struct SearchFound: Sendable {
    let results: [SearchResult]
    let total: Int
}

nonisolated struct SearchIndex: Sendable {
    /// Root, which no path names: the desktop's `ROOT_BLOCK_ID`.
    static let rootId = "00000000-0000-0000-0000-000000000001"
    /// Favorites, whose pins hold a node without being where it stands: a path
    /// walks through it last and names it nowhere, the desktop's `FAVORITES_BLOCK_ID`.
    static let favoritesId = "00000000-0000-0000-0000-000000000006"
    /// The results a page shows.
    static let limit = 50
    /// With fewer found, a typo's neighbours and a word inside another join.
    static let room = 12
    /// A near tier larger than this says nothing, and joins none.
    static let nearCap = 400
    /// The entries a slice of the words' build reads: a slice's work between two looks at whether to stop.
    static let sliceSize = 16_384

    struct Holder: Sendable {
        let node: String
        let field: String
    }

    static let empty = SearchIndex()

    private(set) var snapshot: GraphSnapshot?

    // MARK: The paths, built with `Derived`, before the first frame

    /// Each node's parents (`NodeTable`): the nodes whose rows hold it, search nodes aside.
    private var table: NodeTable = .empty
    /// A value's holder, the newest edited: what a value with no place shows as its path.
    private var holder: [String: Holder] = [:]
    /// Each tag block's name, by its id.
    private var tagOf: [String: String] = [:]
    /// Each calendar day's date, by its id.
    private var dayOf: [String: String] = [:]
    /// Each Calendar node's name as the Mac shows it, by its id.
    private var calendar: [String: CalendarNames.Entry] = [:]
    /// The nodes the words index, and the rows they leave out, a few: the roots, and each tag's Fields,
    /// Options and Template (decision 10).
    private var entries: [String] = []
    private var unindexed: [String] = []

    // MARK: The words, built after the first frame, in slices

    /// What a keystroke reads, once built: nil while the build runs.
    private var words: Words?
    /// The words' build while it runs, which a page's Unlinked mentions wait on.
    private var building: Task<Words?, Never>?

    /// Every indexed node's words, by entry, and each word's entries.
    struct Words: Sendable {
        var ids: [String] = []
        var tagged: [Bool] = []
        var updated: [Double] = []
        /// What can name it: 0 a calendar node, nothing; 1 a code block, its other names alone; 2 its text too.
        var nameable: [UInt8] = []
        /// What Unlinked mentions ask of each entry, kept so a page's list reads no node it can leave out: 1, it
        /// can be listed (a row of a list, neither code nor a field's definition); 2, its text holds a link, an
        /// address or a file.
        var mentionable: [UInt8] = []
        /// The UTF-16 length of its title's words joined by spaces.
        var titleUnits: [Int32] = []
        /// Each entry's words as their places in `vocab`, its title's then its note's, entry after entry: entry
        /// `e`'s title runs from where `e - 1`'s note ends to `titleEnd[e]`, and its note to `noteEnd[e]`.
        /// Four bytes a word: a list of strings a title held 16 a word and 48 a list (backlog #1812).
        var text: [UInt32] = []
        var titleEnd: [UInt32] = []
        var noteEnd: [UInt32] = []
        /// The other names of the entries with any, each name's words, and its words' UTF-16 length joined by spaces.
        var aliases: [Int32: [[UInt32]]] = [:]
        var aliasUnits: [Int32: [Int32]] = [:]
        /// Every entry in decision 32's order: years, months, days, then newest first.
        var order: [Int32] = []
        /// Each entry's place in `order`.
        var rankOf: [Int32] = []
        /// The entry a row stands for: the node its sole link names, past `ids` when that node isn't indexed.
        var foldKey: [Int32] = []
        var extraIds: [String] = []
        /// The distinct words, sorted by their UTF-8 bytes, each word's place by the word, and each word's
        /// entries, ascending: `postings[postingStart[w] ..< postingStart[w + 1]]`.
        var vocab: [String] = []
        var vocabIndex: [String: UInt32] = [:]
        var postingStart: [UInt32] = [0]
        var postings: [Int32] = []
        var tagNames: [String] = []
        /// Each tag's name as words, `_` as a space, and the entries carrying it, by its place in `tagNames`.
        var tagWords: [[String]] = []
        var carrying: [[Int32]] = []

        var count: Int { ids.count }

        func title(_ e: Int) -> ArraySlice<UInt32> {
            text[Int(e == 0 ? 0 : noteEnd[e - 1])..<Int(titleEnd[e])]
        }

        func note(_ e: Int) -> ArraySlice<UInt32> {
            text[Int(titleEnd[e])..<Int(noteEnd[e])]
        }

        func names(_ e: Int) -> [[UInt32]] { aliases[Int32(e)] ?? [] }

        func postings(of word: Int) -> ArraySlice<Int32> {
            postings[Int(postingStart[word])..<Int(postingStart[word + 1])]
        }

        func held(_ word: Int) -> Int { Int(postingStart[word + 1] - postingStart[word]) }
    }

    private init() {}

    /// Search is ready: its words are built, or there is no workspace to search.
    var isReady: Bool { words != nil || snapshot == nil }

    /// Search answers for a workspace: its words are built.
    var answers: Bool { words != nil }

    /// The paths and the whole index, at once: for the tests, and for a caller that waits for all of it.
    @concurrent static func of(_ s: GraphSnapshot) async -> SearchIndex {
        build(s)
    }

    /// The paths and the words, built on the calling thread, slice after slice.
    static func build(_ s: GraphSnapshot, table: NodeTable? = nil, sliceSize: Int = sliceSize) -> SearchIndex {
        var x = paths(s, table: table ?? NodeTable(s))
        x.words = Self.words(of: x, slices: x.slices(size: sliceSize).map { x.slice($0) })
        return x
    }

    /// The paths alone, the words left to `buildWords`: what a page's path, its "Cloned in" and its value's
    /// holder read, at once. `table` is `Derived`'s, shared.
    static func paths(_ s: GraphSnapshot, table: NodeTable, tagOf: [String: String]? = nil, dayOf: [String: String]? = nil,
                      calendar: [String: CalendarNames.Entry]? = nil) -> SearchIndex {
        var x = SearchIndex()
        x.snapshot = s
        x.table = table

        // Holders, and what the index leaves out (decision 10).
        var holders: [String: [(node: String, field: String, updated: Double)]] = [:]
        for (id, node) in s.nodes {
            for f in node.fields ?? [] {
                for v in f.values where s.nodes[v] != nil {
                    holders[v, default: []].append((id, f.field, node.updated))
                }
            }
        }
        for (value, list) in holders {
            let newest = list.min { a, b in a.updated != b.updated ? a.updated > b.updated : a.node < b.node }!
            x.holder[value] = Holder(node: newest.node, field: newest.field)
        }
        var left: Set<String> = [rootId, s.roots.home, s.roots.library, s.roots.calendar, s.roots.tags]
        for (id, list) in holders where !table.hasParents(id) {
            if list.allSatisfy({ ["date", "number"].contains(s.fields[$0.field]?.type) }) { left.insert(id) }
        }
        x.dayOf = dayOf ?? Dictionary(s.days.map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        x.calendar = calendar ?? CalendarNames.entries(in: s)
        x.tagOf = tagOf ?? Dictionary(s.tags.map { ($1.id, $0) }, uniquingKeysWith: { a, _ in a })
        for (id, node) in s.nodes {
            if left.contains(id) || node.kind == "fields" || node.kind == "options" || node.kind == "template" {
                // A row search leaves out can still say a page's name: the Mac's Unlinked mentions list it.
                if table.hasParents(id) { x.unindexed.append(id) }
                continue
            }
            x.entries.append(id)
        }
        return x
    }

    /// The entries' slices, `size` each.
    func slices(size: Int = sliceSize) -> [Range<Int>] {
        stride(from: 0, to: entries.count, by: size).map { $0..<min($0 + size, entries.count) }
    }

    /// The words built off the main thread, slices side by side, `progress` told the entries done after each:
    /// nil when the task is cancelled, a later read having come.
    @concurrent func buildWords(sliceSize: Int = sliceSize, progress: @escaping @Sendable (Int) -> Void) async -> Words? {
        let ranges = slices(size: sliceSize)
        let index = self
        var built: [Int: Slice] = [:]
        var done = 0
        await withTaskGroup(of: (Int, Slice?).self) { group in
            for (i, range) in ranges.enumerated() {
                group.addTask { (i, Task.isCancelled ? nil : index.slice(range)) }
            }
            for await (i, slice) in group {
                guard let slice else { continue }
                built[i] = slice
                done += slice.range.count
                progress(done)
            }
        }
        guard !Task.isCancelled, built.count == ranges.count else { return nil }
        return Self.words(of: self, slices: ranges.indices.map { built[$0]! })
    }

    /// This index with its words, built.
    func with(words: Words?, building: Task<Words?, Never>? = nil) -> SearchIndex {
        var x = self
        x.words = words
        x.building = building
        return x
    }

    /// How many nodes the words index: what "getting ready" counts to.
    var entryCount: Int { entries.count }

    /// How many different words the nodes hold, once built.
    var vocabCount: Int { words?.vocab.count ?? 0 }

    // MARK: Building the words

    /// A slice's words, each a number of the slice's own, and what it found of each entry.
    struct Slice: Sendable {
        let range: Range<Int>
        var vocab: [String] = []
        var text: [UInt32] = []
        var titleEnd: [UInt32] = []
        var noteEnd: [UInt32] = []
        var aliases: [Int32: [[UInt32]]] = [:]
        var aliasUnits: [Int32: [Int32]] = [:]
        var tagged: [Bool] = []
        var updated: [Double] = []
        var nameable: [UInt8] = []
        var mentionable: [UInt8] = []
        var titleUnits: [Int32] = []
        /// 0 a year, 1 a month, 2 a day, 3 any other node.
        var calendarRank: [UInt8] = []
        /// Each tag's entries in the slice, by the tag's place in the snapshot's tags.
        var carrying: [Int: [Int32]] = [:]
    }

    /// The words of the entries in `range`: their texts cut into words by the rule (`eachWord`), and what each
    /// entry needs besides.
    func slice(_ range: Range<Int>) -> Slice {
        guard let s = snapshot else { return Slice(range: range) }
        var out = Slice(range: range)
        var local: [String: UInt32] = [:]
        func add(_ word: String) {
            if let n = local[word] {
                out.text.append(n)
            } else {
                let n = UInt32(out.vocab.count)
                local[word] = n
                out.vocab.append(word)
                out.text.append(n)
            }
        }
        /// The words of `text` added, and their UTF-16 length joined by spaces.
        func addAll(_ text: String) -> Int32 {
            var units = 0
            var count = 0
            Self.eachWord(text) { word, length in
                add(word)
                units += length
                count += 1
            }
            return Int32(units + max(0, count - 1))
        }
        // The calendar's nodes, found and never named: the Calendar's rows, their rows, and the days.
        let years = Set((s.nodes[s.roots.calendar]?.rows ?? []).map(\.id))
        var months = Set<String>()
        for year in years { months.formUnion((s.nodes[year]?.rows ?? []).map(\.id)) }
        let tagIndex = Dictionary(s.tags.keys.sorted().enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        for e in range {
            let id = entries[e]
            let node = s.nodes[id]!
            out.titleUnits.append(addAll(node.title))
            out.titleEnd.append(UInt32(out.text.count))
            if let names = node.aliases, !names.isEmpty {
                var each: [[UInt32]] = []
                var units: [Int32] = []
                for name in names {
                    let from = out.text.count
                    units.append(addAll(name))
                    each.append(Array(out.text[from...]))
                    out.text.removeSubrange(from...)
                }
                out.aliases[Int32(e)] = each
                out.aliasUnits[Int32(e)] = units
            }
            _ = addAll(node.note ?? "")
            out.noteEnd.append(UInt32(out.text.count))
            out.tagged.append(!(node.tags ?? []).isEmpty)
            out.updated.append(node.updated)
            out.mentionable.append(Self.mentionable(id, node, in: s, table: table))
            let rank: UInt8 = years.contains(id) ? 0 : months.contains(id) ? 1 : dayOf[id] != nil ? 2 : 3
            out.calendarRank.append(rank)
            out.nameable.append(rank < 3 ? 0 : node.kind == "code" ? 1 : 2)
            for t in node.tags ?? [] {
                if let i = tagIndex[t], out.carrying[i]?.last != Int32(e) { out.carrying[i, default: []].append(Int32(e)) }
            }
        }
        return out
    }

    /// A text's words as the rule cuts them (`SearchWords.searchWords`), each with its UTF-16 length. An ASCII
    /// text is read byte by byte: there a word is a run of letters and digits, in lower case, which is what the
    /// rule gives it, and no word allocates; any other text goes through the rule itself.
    static func eachWord(_ text: String, _ each: (String, Int) -> Void) {
        var text = text
        let ascii = text.withUTF8 { bytes -> Bool in
            for b in bytes where b >= 0x80 { return false }
            var i = 0
            let n = bytes.count
            while i < n {
                while i < n && !SearchWords.isLetterOrNumber(bytes[i]) { i += 1 }
                let start = i
                while i < n && SearchWords.isLetterOrNumber(bytes[i]) { i += 1 }
                guard i > start else { continue }
                let word = String(unsafeUninitializedCapacity: i - start) { out in
                    for k in 0..<(i - start) {
                        let b = bytes[start + k]
                        out[k] = b >= 0x41 && b <= 0x5A ? b + 0x20 : b
                    }
                    return i - start
                }
                each(word, i - start)
            }
            return true
        }
        if ascii { return }
        for word in SearchWords.searchWords(text) { each(word, word.utf16.count) }
    }

    /// The slices put together: one vocabulary, sorted, each word's entries, and the walk order.
    private static func words(of x: SearchIndex, slices: [Slice]) -> Words {
        guard let s = x.snapshot else { return Words() }
        var w = Words()
        w.ids = x.entries
        let n = x.entries.count

        // One vocabulary: each slice's words take a number of the whole, then the words are sorted by their bytes.
        var number: [String: UInt32] = [:]
        var remaps: [[UInt32]] = []
        var vocab: [String] = []
        for slice in slices {
            remaps.append(slice.vocab.map { word in
                if let k = number[word] { return k }
                let k = UInt32(vocab.count)
                number[word] = k
                vocab.append(word)
                return k
            })
        }
        let sorted = vocab.indices.sorted { vocab[$0].utf8.lexicographicallyPrecedes(vocab[$1].utf8) }
        var place = [UInt32](repeating: 0, count: vocab.count)
        for (at, k) in sorted.enumerated() { place[k] = UInt32(at) }
        w.vocab = sorted.map { vocab[$0] }
        for (word, k) in number { number[word] = place[Int(k)] }
        w.vocabIndex = number
        vocab = []

        // Each entry's words in the vocabulary's numbers, and what the slices found of each.
        w.text.reserveCapacity(slices.reduce(0) { $0 + $1.text.count })
        for (slice, remap) in zip(slices, remaps) {
            let base = UInt32(w.text.count)
            for k in slice.text { w.text.append(place[Int(remap[Int(k)])]) }
            w.titleEnd += slice.titleEnd.map { $0 + base }
            w.noteEnd += slice.noteEnd.map { $0 + base }
            for (e, names) in slice.aliases { w.aliases[e] = names.map { $0.map { place[Int(remap[Int($0)])] } } }
            w.aliasUnits.merge(slice.aliasUnits) { a, _ in a }
            w.tagged += slice.tagged
            w.updated += slice.updated
            w.nameable += slice.nameable
            w.mentionable += slice.mentionable
            w.titleUnits += slice.titleUnits
        }
        let calendarRank = slices.flatMap(\.calendarRank)

        // Each word's entries: counted, then placed, an entry once a word, in ascending order.
        var seen = [Int32](repeating: -1, count: w.vocab.count)
        var count = [UInt32](repeating: 0, count: w.vocab.count + 1)
        func eachWord(of e: Int, _ body: (Int) -> Void) {
            for k in w.title(e) { body(Int(k)) }
            for name in w.names(e) { for k in name { body(Int(k)) } }
            for k in w.note(e) { body(Int(k)) }
        }
        for e in 0..<n {
            eachWord(of: e) { k in
                if seen[k] != Int32(e) {
                    seen[k] = Int32(e)
                    count[k + 1] += 1
                }
            }
        }
        for k in 0..<w.vocab.count { count[k + 1] += count[k] }
        w.postingStart = count
        var next = Array(count.dropLast())
        w.postings = [Int32](repeating: 0, count: Int(count.last ?? 0))
        seen = [Int32](repeating: -1, count: w.vocab.count)
        for e in 0..<n {
            eachWord(of: e) { k in
                if seen[k] != Int32(e) {
                    seen[k] = Int32(e)
                    w.postings[Int(next[k])] = Int32(e)
                    next[k] += 1
                }
            }
        }

        // The tags, each with the entries carrying it.
        w.tagNames = s.tags.keys.sorted()
        w.tagWords = w.tagNames.map { SearchWords.searchWords($0.replacingOccurrences(of: "_", with: " ")) }
        w.carrying = w.tagNames.indices.map { i in slices.flatMap { $0.carrying[i] ?? [] } }

        // The walk order (decision 32): years by title, months by title, days by date, then newest first.
        let ids = w.ids
        w.order = (0..<Int32(n)).sorted { a, b in
            let ca = calendarRank[Int(a)]
            let cb = calendarRank[Int(b)]
            if ca != cb { return ca < cb }
            switch ca {
            case 0, 1:
                let ta = s.nodes[ids[Int(a)]]!.title
                let tb = s.nodes[ids[Int(b)]]!.title
                if ta != tb { return ta.utf8.lexicographicallyPrecedes(tb.utf8) }
            case 2:
                let da = x.dayOf[ids[Int(a)]] ?? ""
                let db = x.dayOf[ids[Int(b)]] ?? ""
                if da != db { return da < db }
            default:
                if w.updated[Int(a)] != w.updated[Int(b)] { return w.updated[Int(a)] > w.updated[Int(b)] }
            }
            return ids[Int(a)] < ids[Int(b)]
        }
        w.rankOf = Array(repeating: 0, count: n)
        for (place, e) in w.order.enumerated() { w.rankOf[Int(e)] = Int32(place) }

        // A row whose whole text is one link stands for the node it names.
        var entryOf = [Int32](repeating: -1, count: x.table.count)
        for (e, id) in ids.enumerated() {
            if let k = x.table.number(of: id) { entryOf[Int(k)] = Int32(e) }
        }
        var extraIndex: [String: Int32] = [:]
        w.foldKey = (0..<Int32(n)).map { e in
            let start = ids[Int(e)]
            var id = start
            var walked: Set<String> = [id]
            while let node = s.nodes[id], RowText.isSoleLink(node), case .link(let target) = node.runs?.first?.kind, s.nodes[target] != nil {
                if walked.contains(target) {
                    id = start
                    break
                }
                walked.insert(target)
                id = target
            }
            if id == start { return e }
            if let k = x.table.number(of: id), entryOf[Int(k)] >= 0 { return entryOf[Int(k)] }
            if let extra = extraIndex[id] { return extra }
            let extra = Int32(n + w.extraIds.count)
            extraIndex[id] = extra
            w.extraIds.append(id)
            return extra
        }
        return w
    }

    // MARK: Search

    /// The vocab's range of words `t` starts, by UTF-8 bytes.
    private static func prefixRange(_ t: String, in vocab: [String]) -> Range<Int> {
        var lo = 0
        var hi = vocab.count
        while lo < hi {
            let mid = (lo + hi) / 2
            if vocab[mid].utf8.lexicographicallyPrecedes(t.utf8) { lo = mid + 1 } else { hi = mid }
        }
        var end = lo
        while end < vocab.count && SearchWords.starts(vocab[end], with: t) { end += 1 }
        return lo..<end
    }

    /// The vocab's words holding `t` past their start, most held first: a word inside another.
    private static func insideWords(_ t: String, in w: Words) -> [Int] {
        guard t.utf16.count >= 3, t.unicodeScalars.allSatisfy(SearchWords.isLetterOrNumber) else { return [] }
        let found = w.vocab.indices.filter { SearchWords.indexOf(w.vocab[$0], t) > 0 }
        return Array(sortedByCount(found, in: w).prefix(8))
    }

    /// A typed word's neighbours one edit away, most held first.
    private static func typoWords(_ t: String, in w: Words) -> [Int] {
        guard t.utf16.count >= SearchWords.typoMinLetters else { return [] }
        return Array(sortedByCount(SearchWords.editsOf(t).compactMap { w.vocabIndex[$0].map(Int.init) }, in: w).prefix(8))
    }

    private static func sortedByCount(_ words: [Int], in w: Words) -> [Int] {
        words.sorted { a, b in
            w.held(a) != w.held(b) ? w.held(a) > w.held(b) : w.vocab[a].utf8.lexicographicallyPrecedes(w.vocab[b].utf8)
        }
    }

    /// A name a search found, with `namedFrom`'s sort keys.
    private struct Named {
        let e: Int32
        let exact: Bool
        let tagged: Bool
        let words: Int32
        let units: Int32
        let rank: Int32
    }

    /// The typed words as the vocabulary numbers them, for the rule's tests on an entry's numbered words: a word
    /// equal to a typed one has its number, and a word a typed one starts sits in its range.
    private struct Typed {
        /// Each typed word's number, nil for a word no node holds.
        let numbers: [UInt32?]
        /// Each typed word's range of the words it starts.
        let ranges: [Range<Int>]
        /// Each typed word's other forms the vocabulary holds.
        let variants: [Set<UInt32>]

        var count: Int { numbers.count }

        /// `SearchWords.startsWithWords`: the words start with the typed ones, the last as a prefix.
        func startsWith(_ ws: ArraySlice<UInt32>) -> Bool {
            let n = count
            if n == 0 || ws.count < n { return false }
            let at = ws.startIndex
            for k in 0..<(n - 1) {
                guard let t = numbers[k], ws[at + k] == t else { return false }
            }
            return ranges[n - 1].contains(Int(ws[at + n - 1]))
        }

        /// The words are the typed ones, whole.
        func equals<C: Collection<UInt32>>(_ ws: C) -> Bool {
            guard ws.count == count else { return false }
            for (k, word) in ws.enumerated() {
                guard let t = numbers[k], word == t else { return false }
            }
            return true
        }

        /// `SearchWords.holdsRun`: the words hold the typed ones in that order, the last as a prefix.
        func holdsRun<C: RandomAccessCollection<UInt32>>(_ ws: C) -> Bool where C.Index == Int {
            let last = count - 1
            if last < 0 { return false }
            var i = ws.startIndex
            while i + last < ws.endIndex {
                var k = 0
                while k <= last {
                    let word = ws[i + k]
                    let fits = k == last ? ranges[k].contains(Int(word)) : numbers[k] == word
                    if !fits { break }
                    k += 1
                }
                if k > last { return true }
                i += 1
            }
            return false
        }

        /// `SearchWords.matchesWords`: every typed word is held by one of the words, by its start or another form.
        func matches(_ ws: [UInt32]) -> Bool {
            (0..<count).allSatisfy { k in ws.contains { ranges[k].contains(Int($0)) || variants[k].contains($0) } }
        }
    }

    func search(_ query: String, limit: Int = SearchIndex.limit) -> SearchFound {
        let typed = SearchWords.typedWords(query)
        let words = typed.words
        guard !words.isEmpty, snapshot != nil, let w = self.words else { return SearchFound(results: [], total: 0) }
        let n = w.count
        let numbered = Typed(
            numbers: words.map { w.vocabIndex[$0] },
            ranges: words.map { Self.prefixRange($0, in: w.vocab) },
            variants: typed.variants.map { Set($0.compactMap { w.vocabIndex[$0] }) }
        )
        func mark(_ mask: inout [Bool], _ word: Int) {
            for e in w.postings(of: word) { mask[Int(e)] = true }
        }

        // Each typed word's nodes: those whose words it starts, then with its other forms.
        var prefixes: [[Bool]] = []
        var matches: [[Bool]] = []
        var held: [Bool] = []
        for k in words.indices {
            var prefix = [Bool](repeating: false, count: n)
            let range = numbered.ranges[k]
            for i in range { mark(&prefix, i) }
            var match = prefix
            var variantHeld = false
            for v in typed.variants[k] {
                if let i = w.vocabIndex[v] {
                    mark(&match, Int(i))
                    variantHeld = true
                }
            }
            prefixes.append(prefix)
            matches.append(match)
            held.append(!range.isEmpty || variantHeld)
        }
        var every = matches[0]
        for k in matches.indices.dropFirst() {
            let m = matches[k]
            for e in 0..<n where every[e] && !m[e] { every[e] = false }
        }

        // The nodes carrying a tag whose name matches.
        var carriers = [Bool](repeating: false, count: n)
        for r in SearchWords.rankByNames(Array(w.tagNames.indices), query, { [w.tagWords[$0]] }) where r.match != nil {
            for e in w.carrying[r.item] { carriers[Int(e)] = true }
        }

        // One walk of `order`: each found entry's tier, the buckets left in decision 32's order.
        let single = words.count == 1
        let prefix0 = prefixes[0]
        var named: [Named] = []
        var buckets: [[Int32]] = Array(repeating: [], count: SearchTier.near.rawValue)
        var found = 0
        for e32 in w.order {
            let e = Int(e32)
            guard every[e] || carriers[e] else { continue }
            found += 1
            // Named: the title, then each other name, the one with the fewest words kept.
            let can = w.nameable[e]
            let title = w.title(e)
            let names = w.names(e)
            var best: (words: Int, units: Int32, exact: Bool)?
            if can == 2, numbered.startsWith(title) {
                best = (title.count, w.titleUnits[e], numbered.equals(title))
            }
            if can >= 1, !names.isEmpty {
                let units = w.aliasUnits[e32] ?? []
                for i in names.indices where numbered.startsWith(names[i][...]) {
                    if best == nil || names[i].count < best!.words { best = (names[i].count, units[i], numbered.equals(names[i])) }
                }
            }
            if let best {
                named.append(Named(e: e32, exact: best.exact, tagged: w.tagged[e], words: Int32(best.words), units: best.units, rank: w.rankOf[e]))
                continue
            }
            let tier: SearchTier
            if numbered.equals(title) || names.contains(where: { numbered.equals($0) }) {
                tier = .exactly
            } else if single
                ? prefix0[e]
                : (numbered.holdsRun(title) || names.contains { numbered.holdsRun($0) } || numbered.holdsRun(w.note(e))) {
                tier = .inOrder
            } else if !names.isEmpty && numbered.matches(names.flatMap { $0 }) {
                tier = .otherName
            } else if carriers[e] {
                tier = .tag
            } else {
                tier = .everyWord
            }
            buckets[tier.rawValue - 1].append(e32)
        }
        // `namedFrom`'s sort, on integer keys.
        named.sort { a, b in
            if a.exact != b.exact { return a.exact }
            if a.tagged != b.tagged { return a.tagged }
            if a.words != b.words { return a.words < b.words }
            if a.units != b.units { return a.units < b.units }
            return a.rank < b.rank
        }

        // A typo's neighbours, or a word inside another, while the list has room.
        var nearEntries: [Int32] = []
        var near: [String] = []
        if found < Self.room {
            var candidates: [[Bool]]?
            if held.contains(false) {
                var each: [[Bool]] = []
                var ok = true
                for k in words.indices {
                    if held[k] {
                        each.append(matches[k])
                        continue
                    }
                    var chosen = Self.typoWords(words[k], in: w)
                    if chosen.isEmpty {
                        chosen = Self.insideWords(words[k], in: w)
                    } else {
                        near += chosen.map { w.vocab[$0] }
                    }
                    if chosen.isEmpty {
                        ok = false
                        break
                    }
                    var mask = [Bool](repeating: false, count: n)
                    for i in chosen { mark(&mask, i) }
                    each.append(mask)
                }
                if ok { candidates = each }
            } else {
                let inside = words.map { Self.insideWords($0, in: w) }
                if inside.contains(where: { !$0.isEmpty }) {
                    candidates = words.indices.map { k in
                        var mask = matches[k]
                        for i in inside[k] { mark(&mask, i) }
                        return mask
                    }
                }
            }
            if let candidates {
                for e32 in w.order {
                    let e = Int(e32)
                    if every[e] || carriers[e] { continue }
                    if candidates.allSatisfy({ $0[e] }) { nearEntries.append(e32) }
                }
                if nearEntries.count > Self.nearCap { nearEntries = [] }
            }
        }

        // Fold and cut in one walk: each node once, only the results shown built.
        var seen = [Bool](repeating: false, count: n + w.extraIds.count)
        var results: [SearchResult] = []
        results.reserveCapacity(min(limit, found + nearEntries.count))
        var total = 0
        func take(_ e: Int32, _ tier: SearchTier, _ near: [String]) {
            let key = Int(w.foldKey[Int(e)])
            if seen[key] { return }
            seen[key] = true
            total += 1
            if results.count < limit {
                results.append(SearchResult(id: key < n ? w.ids[key] : w.extraIds[key - n], tier: tier, near: near))
            }
        }
        for r in named { take(r.e, .named, []) }
        for (i, bucket) in buckets.enumerated() {
            let tier = SearchTier(rawValue: i + 1)!
            for e in bucket { take(e, tier, []) }
        }
        for e in nearEntries { take(e, .near, near) }
        return SearchFound(results: results, total: total)
    }

    // MARK: Unlinked mentions

    /// The names a page's Unlinked mentions look for (`mentionMatch`, `nodeNames`): its text as a label reads it
    /// and its other names, each of 4 UTF-8 bytes or more, as their words. A formula goes by its name, and a
    /// search with no title of its own by none.
    static func mentionNames(of node: SnapshotNode) -> [[String]] {
        var main = node.kind == "formula" ? (node.formula?.name ?? node.title) : node.title
        if node.kind == "search" && main == "Untitled search" { main = "" }
        let all = [main.trimmingCharacters(in: .whitespacesAndNewlines)] + (node.aliases ?? [])
        return all.filter { $0.utf8.count >= 4 }.map(SearchWords.searchWords).filter { !$0.isEmpty }
    }

    /// An entry's `mentionable` flags.
    private static func mentionable(_ id: String, _ node: SnapshotNode, in s: GraphSnapshot, table: NodeTable) -> UInt8 {
        let listed = table.hasParents(id) && node.kind != "code" && s.fields[id] == nil
        return (listed ? 1 : 0) | (holdsSpans(node) ? 2 : 0)
    }

    /// Whether a row's text holds a link, an address or a file: the Mac's `MAY_HOLD_SPANS`. A formula row's links
    /// are in its formula (backlog #1838).
    private static func holdsSpans(_ node: SnapshotNode) -> Bool {
        if node.formula?.links?.isEmpty == false { return true }
        return node.runs?.contains { run in
            if run.formula?.links?.isEmpty == false { return true }
            return switch run.kind {
            case .link, .web, .file: true
            case .text, .code: false
            }
        } ?? false
    }

    /// Whether a run is one Unlinked mentions read past (`blankLinkSpans`): a link, a web address, a file, a formula.
    private static func blanked(_ run: SnapshotRun) -> Bool {
        switch run.kind {
        case .link, .web, .file: true
        case .text: run.formula != nil
        case .code: false
        }
    }

    /// A row's words with its links, web addresses, files and formulas made spaces (`blankLinkSpans`), so no
    /// word of it reads from inside one.
    static func wordsOutsideLinks(_ runs: [SnapshotRun]) -> [String] {
        var text = ""
        for run in runs { text += blanked(run) ? " " : run.s }
        return SearchWords.searchWords(text)
    }

    /// Of a row whose text says one of `names` as the index reads it, its links by their labels, whether it still
    /// says one with its links, addresses, files and formulas made spaces, and has no link to `page` (the Mac's
    /// `unlinkedText`). `ascii`: every word of the names is ASCII, so a label's lower case is its folded words.
    static func saysOutsideLinks(_ node: SnapshotNode, page: String, names: [[String]], ascii: Bool) -> Bool {
        // A formula row: its links are in its formula, and its title shows each as `[[label]]` (backlog #1838).
        if let links = node.formula?.links, !links.isEmpty {
            if links.contains(page) { return false }
            let words = SearchWords.searchWords(node.title.replacingOccurrences(of: #"\[\[.*?\]\]"#, with: " ", options: .regularExpression))
            for name in names where SearchWords.holdsInOrder(words, name) { return true }
            return false
        }
        guard let runs = node.runs, holdsSpans(node) else { return true }
        for run in runs {
            if case .link(let id) = run.kind, id == page { return false }
            if run.formula?.links?.contains(page) == true { return false }
        }
        if ascii && blankingKeeps(runs, names) { return true }
        let words = wordsOutsideLinks(runs)
        for name in names where SearchWords.holdsInOrder(words, name) { return true }
        return false
    }

    /// Whether making the row's blanked runs spaces leaves every name its text says said, without reading its words
    /// again: each such run is ASCII, holds none of the names' words even inside another, and starts and ends where
    /// a word does. The words a match is made of then all come from the runs kept, side by side as before.
    private static func blankingKeeps(_ runs: [SnapshotRun], _ names: [[String]]) -> Bool {
        func wordy(_ s: Unicode.Scalar?) -> Bool {
            guard let s else { return false }
            return SearchWords.isLetterOrNumber(s) || SearchWords.isMark(s)
        }
        var before: Unicode.Scalar? = nil
        for (i, run) in runs.enumerated() {
            if blanked(run) {
                guard run.s.utf8.allSatisfy({ $0 < 0x80 }) else { return false }
                let lower = run.s.lowercased()
                for name in names {
                    for word in name where lower.contains(word) { return false }
                }
                let first = run.s.unicodeScalars.first, last = run.s.unicodeScalars.last
                if wordy(before) && wordy(first) { return false }
                if i + 1 < runs.count, wordy(last), wordy(runs[i + 1].s.unicodeScalars.first) { return false }
            }
            before = run.s.unicodeScalars.last ?? before
        }
        return true
    }

    /// "Unlinked mentions" (`unlinked-mentions.ts`): the rows whose text says one of the page's names, its words
    /// whole and in order, outside every link, with no link to the page, one entry a place in "Mentioned in"'s
    /// order. None on a tag's page or a field's. The candidates are each name's rarest word's nodes, as the
    /// Mac's full-text index finds them, kept when their text says a name as the index reads it; a row holding
    /// a link, an address or a file is read again with those made spaces (`MAY_HOLD_SPANS`). Left out: the page
    /// itself, code, a field's definition, a value with no row.
    func unlinked(of id: String, in relations: RelationIndex) -> [RelationIndex.Entry] {
        guard let s = snapshot, let w = words, let page = s.nodes[id], tagOf[id] == nil, s.fields[id] == nil else { return [] }
        let names = Self.mentionNames(of: page)
        if names.isEmpty { return [] }
        let ascii = names.allSatisfy { $0.allSatisfy { $0.utf8.allSatisfy { $0 < 0x80 } } }
        var candidates: [Int32] = []
        // Each name as the vocabulary numbers it: a name with a word no node holds no indexed row says.
        var numbered: [[UInt32]] = []
        for name in names {
            let held = name.map { w.vocabIndex[$0] }
            guard !held.contains(where: { $0 == nil }) else { continue }
            let each = held.map { $0! }
            numbered.append(each)
            let rarest = each.min { w.held(Int($0)) < w.held(Int($1)) }!
            candidates += w.postings(of: Int(rarest))
        }
        if names.count > 1 {
            candidates.sort()
            candidates = candidates.reduce(into: []) { out, e in if out.last != e { out.append(e) } }
        }
        func says(_ words: [String]) -> Bool {
            for name in names where SearchWords.holdsInOrder(words, name) { return true }
            return false
        }
        /// `SearchWords.holdsInOrder` on numbered words: the title holds a name's words whole and in order.
        func saysNumbered(_ title: ArraySlice<UInt32>) -> Bool {
            for name in numbered where name.count <= title.count {
                for i in title.startIndex...(title.endIndex - name.count) where title[i..<(i + name.count)].elementsEqual(name) {
                    return true
                }
            }
            return false
        }
        // Each row found, with its last edit, for the list's order: the newest edit first, then the newer id.
        var found: [(id: String, updated: Double)] = []
        for e32 in candidates {
            let e = Int(e32)
            let flags = w.mentionable[e]
            guard flags & 1 != 0, w.ids[e] != id, saysNumbered(w.title(e)) else { continue }
            if flags & 2 != 0 {
                guard let node = s.nodes[w.ids[e]], Self.saysOutsideLinks(node, page: id, names: names, ascii: ascii) else { continue }
            }
            found.append((w.ids[e], w.updated[e]))
        }
        for cid in unindexed where cid != id {
            guard let node = s.nodes[cid], node.kind != "code", s.fields[cid] == nil, says(SearchWords.searchWords(node.title)),
                  Self.saysOutsideLinks(node, page: id, names: names, ascii: ascii) else { continue }
            found.append((cid, node.updated))
        }
        found.sort { a, b in a.updated != b.updated ? a.updated > b.updated : a.id > b.id }
        return relations.placed(sorted: found.map(\.id))
    }

    /// `unlinked(of:in:)` off the main thread, for a page to take when it lands: while the words are built, it
    /// waits for them.
    @concurrent func unlinkedLater(of id: String, in relations: RelationIndex) async -> [RelationIndex.Entry] {
        if words == nil, let building, let built = await building.value { return with(words: built).unlinked(of: id, in: relations) }
        return unlinked(of: id, in: relations)
    }

    // MARK: Path

    /// A node's label in a path: a section's title, a tag by its name, a Calendar node as the Mac names it
    /// (`CalendarNames`). `bare`: a day with no year, as a trail names it under its year's crumb.
    private func label(_ id: String, bare: Bool = false) -> String {
        guard let s = snapshot, let node = s.nodes[id] else { return "…" }
        if [s.roots.home, s.roots.library, s.roots.calendar, s.roots.tags].contains(id) { return node.title }
        if let tag = tagOf[id] { return tag.replacingOccurrences(of: "_", with: " ") }
        if let e = calendar[id] { return bare ? e.bare : e.name }
        return node.title.isEmpty ? "…" : node.title
    }

    /// The nodes above a node, top first: each step a place outside the Library first, then the oldest,
    /// the Library after those and Favorites last (the desktop's `LOCATION_ORDER`); Root left out.
    private func above(_ id: String) -> [String] {
        guard let s = snapshot else { return [] }
        func rank(_ p: String) -> Int { p == Self.favoritesId ? 2 : p == s.roots.library ? 1 : 0 }
        var out: [String] = []
        var walked: Set<String> = [id]
        var at = id
        for _ in 0..<32 {
            let next = (table.parents(of: at) ?? []).filter { !walked.contains($0) }.min { a, b in
                if rank(a) != rank(b) { return rank(a) < rank(b) }
                let ca = s.nodes[a]?.created ?? 0
                let cb = s.nodes[b]?.created ?? 0
                return ca != cb ? ca < cb : a < b
            }
            guard let next, next != Self.rootId else { break }
            walked.insert(next)
            out.append(next)
            at = next
        }
        return out.reversed()
    }

    /// The path's crumbs under a result, the desktop's rule (`pathCrumbs`, `buildBreadcrumb`):
    /// nil when there are none, or they are the Library alone; Favorites named nowhere. A value
    /// with no place names its holder's path, its holder and the field.
    func crumbs(of id: String) -> [String]? {
        crumbItems(of: id)?.map(\.label)
    }

    /// The path's crumbs as drawn: each with its node's icon before it, as the Mac's crumbs show it.
    func shownCrumbs(of id: String) -> [String]? {
        crumbItems(of: id)?.map(\.shown)
    }

    /// A path's crumb: the node it opens, none on a value's field, and that node's icon.
    struct Crumb: Equatable {
        let id: String?
        let label: String
        var icon: String? = nil

        /// The label as drawn, the icon and a no-break space before it.
        var shown: String { RowText.titled(label, icon: icon) }
    }

    /// `crumbs(of:)` with each crumb's node, for the path above a page. A trail
    /// that holds a year's crumb names the days under it without their year (the Mac's `yearShown`).
    /// `place`: the parent a row is listed at, when a list gives a row once a place (a relation's entry): the path
    /// is then that place's, whichever place the node's own path would take.
    func crumbItems(of id: String, trail: Bool = false, through place: String? = nil) -> [Crumb]? {
        guard let s = snapshot else { return nil }
        let nodes: [String]
        var tail: [Crumb] = []
        if let place {
            nodes = (above(place) + [place]).filter { $0 != Self.favoritesId && $0 != Self.rootId }
            if nodes == [s.roots.library] { return nil }
        } else if !table.hasParents(id), let h = holder[id] {
            nodes = above(h.node).filter { $0 != Self.favoritesId } + [h.node]
            tail = [Crumb(id: nil, label: s.fields[h.field]?.name ?? h.field)]
        } else {
            nodes = above(id).filter { $0 != Self.favoritesId }
            if nodes == [s.roots.library] { return nil }
        }
        let bare = trail && nodes.contains { calendar[$0]?.level == .year }
        let items = nodes.map { Crumb(id: $0, label: label($0, bare: bare), icon: s.nodes[$0]?.icon) } + tail
        return items.isEmpty ? nil : items
    }

    /// The path's line within `limit` UTF-16 units: whole when it fits, else
    /// "… › " and the most last crumbs that fit, whole, never fewer than the
    /// last two: a value's holder and its field, a row's parent and the one
    /// above it (decision 17; the first build kept one, and four of nine
    /// "projecto" values under long meeting titles read "… › projecto").
    /// The line's head truncation shows the end of a line still too long.
    static func pathLine(_ crumbs: [String], limit: Int) -> String {
        let joined = crumbs.joined(separator: " › ")
        if joined.utf16.count <= limit || crumbs.count <= 2 { return joined }
        let lead = "… › "
        var kept = Array(crumbs.suffix(2))
        var length = lead.utf16.count + kept.joined(separator: " › ").utf16.count
        for crumb in crumbs.dropLast(2).reversed() {
            let next = length + 3 + crumb.utf16.count
            if next > limit { break }
            kept.insert(crumb, at: 0)
            length = next
        }
        return lead + kept.joined(separator: " › ")
    }
}
