import Foundation

// The one rule for what a search finds (docs/plans/s5-one-search.md, The
// rule), ported from `packages/shared/src/search-words.ts`: each function
// here has its twin there, under the same name and in the same order, and
// `packages/shared/fixtures/search-words.json` holds both to the same
// answers (SearchWordsTests.swift). Offsets are UTF-16, as JavaScript's;
// prefixes and the sort order read UTF-8 bytes; a word inside another is a
// literal search (docs/plans/m5-phone-search.md, decision 20).

nonisolated enum SearchWords {
    // MARK: Characters

    @inline(__always) static func isLetterOrNumber(_ b: UInt8) -> Bool {
        (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A)
    }

    /// JavaScript's `[\p{L}\p{N}]`.
    static func isLetterOrNumber(_ s: Unicode.Scalar) -> Bool {
        if s.isASCII { return isLetterOrNumber(UInt8(s.value)) }
        switch s.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber:
            return true
        default:
            return false
        }
    }

    /// JavaScript's `\p{M}`.
    static func isMark(_ s: Unicode.Scalar) -> Bool {
        switch s.properties.generalCategory {
        case .nonspacingMark, .spacingMark, .enclosingMark: return true
        default: return false
        }
    }

    /// Scripts written without spaces between words: Han, Hiragana, Katakana, Thai, Lao, Khmer, Myanmar.
    static func isUnspaced(_ s: Unicode.Scalar) -> Bool {
        switch s.value {
        case 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0x20000...0x2FA1F,
             0x3040...0x309F,
             0x30A0...0x30FF, 0x31F0...0x31FF, 0xFF66...0xFF9F,
             0x0E00...0x0E7F, 0x0E80...0x0EFF,
             0x1780...0x17FF, 0x19E0...0x19FF,
             0x1000...0x109F, 0xA9E0...0xA9FF, 0xAA60...0xAA7F:
            return true
        default:
            return false
        }
    }

    // MARK: Strings as JavaScript reads them

    /// JavaScript's `a.startsWith(b)` on folded words, by bytes.
    @inline(__always) static func starts(_ a: String, with b: String) -> Bool {
        a.utf8.starts(with: b.utf8)
    }

    /// JavaScript's `a.endsWith(b)` for an ASCII ending.
    @inline(__always) static func ends(_ a: String, with b: String) -> Bool {
        let n = b.utf8.count
        return a.utf8.count >= n && a.utf8.suffix(n).elementsEqual(b.utf8)
    }

    /// JavaScript's `a.length`.
    @inline(__always) static func length(_ a: String) -> Int { a.utf16.count }

    /// JavaScript's `a.slice(0, -n)`, `n` UTF-16 units off the end.
    static func dropLast(_ a: String, _ n: Int) -> String {
        let u = Array(a.utf16)
        return String(decoding: u[..<max(0, u.count - n)], as: UTF16.self)
    }

    /// JavaScript's `a.indexOf(b)`: a UTF-16 offset, or -1.
    static func indexOf(_ a: String, _ b: String) -> Int {
        let r = (a as NSString).range(of: b, options: .literal)
        return r.location == NSNotFound ? -1 : r.location
    }

    // MARK: The rule

    /// A word's letters, lower case, accents off. Twin of `foldWord`.
    static func foldWord(_ word: String) -> String {
        if word.utf8.allSatisfy({ $0 < 0x80 }) { return word.lowercased() }
        var out = String.UnicodeScalarView()
        for s in word.lowercased().decomposedStringWithCanonicalMapping.unicodeScalars where !isMark(s) {
            out.append(s)
        }
        return String(out)
    }

    /// A word as a text holds it: folded, and where it stands in the text, in UTF-16. Twin of `WordAt`.
    struct WordAt: Equatable, Sendable {
        let word: String
        let start: Int
        let end: Int
    }

    /// A text's words as the rule cuts them, each with where it stands. Twin of `wordsAt`.
    static func wordsAt(_ text: String) -> [WordAt] {
        var out: [WordAt] = []
        var run = String.UnicodeScalarView()
        var runStart = 0
        var unspaced = false
        var offset = 0
        var inWord = false
        func close() {
            guard inWord else { return }
            inWord = false
            let s = String(run)
            if !unspaced {
                out.append(WordAt(word: foldWord(s), start: runStart, end: offset))
                return
            }
            let ns = s as NSString
            ns.enumerateSubstrings(in: NSRange(location: 0, length: ns.length), options: .byWords) { sub, range, _, _ in
                guard let sub else { return }
                out.append(WordAt(word: foldWord(sub), start: runStart + range.location, end: runStart + range.location + range.length))
            }
        }
        for scalar in text.unicodeScalars {
            if inWord {
                if isLetterOrNumber(scalar) || isMark(scalar) {
                    run.append(scalar)
                    if !unspaced, isUnspaced(scalar) { unspaced = true }
                } else {
                    close()
                }
            }
            if !inWord, isLetterOrNumber(scalar) {
                inWord = true
                run = String.UnicodeScalarView()
                run.append(scalar)
                runStart = offset
                unspaced = isUnspaced(scalar)
            }
            offset += scalar.utf16.count
        }
        close()
        return out
    }

    /// A text's words, folded: what the index holds for it, and how a query is cut. Twin of `searchWords`.
    static func searchWords(_ text: String) -> [String] {
        wordsAt(text).map(\.word)
    }

    // A plural's endings and the singular's, on folded text; the last ending
    // comes off only after a stem ending as its singulars do. Twin of `PLURALS`.
    static let plurals: [(plural: String, singular: String, after: [String]?)] = [
        ("oes", "ao", nil), // reuniões, reunião
        ("aes", "ao", nil), // alemães, alemão
        ("ais", "al", nil), // animais, animal
        ("eis", "el", nil), // papéis, papel
        ("ois", "ol", nil), // lençóis, lençol
        ("uis", "ul", nil), // azuis, azul
        ("ns", "m", nil), // nuvens, nuvem
        ("ies", "y", nil), // cities, city
        ("es", "", ["r", "z", "s", "x", "ch", "sh"]), // flores, flor; vozes, voz; boxes, box
        ("s", "", nil), // casas, casa; notes, note
    ]

    /// JavaScript's `/(?:[rzsx]|ch|sh)$/`.
    static func endsAsEs(_ w: String) -> Bool {
        ["r", "z", "s", "x", "ch", "sh"].contains { ends(w, with: $0) }
    }

    /// The singulars a folded word's endings allow, itself first. Twin of `singularForms`.
    static func singularForms(_ word: String) -> [String] {
        var out = [word]
        if ends(word, with: "ss") { return out }
        for (plural, singular, after) in plurals {
            if !ends(word, with: plural) { continue }
            let stem = dropLast(word, length(plural))
            if length(stem) < 2 || length(stem) + length(singular) < 3 { continue }
            if let after, !after.contains(where: { ends(stem, with: $0) }) { continue }
            out.append(stem + singular)
        }
        return out
    }

    /// The plurals a folded word may take, by the same table read back. Twin of `pluralForms`.
    static func pluralForms(_ word: String) -> [String] {
        var out: [String] = []
        func stemmed(_ ending: Int, _ plurals: String...) {
            let stem = dropLast(word, ending)
            if length(stem) >= 2 { for p in plurals { out.append(stem + p) } }
        }
        let u = Array(word.utf16)
        let last2 = u.count >= 2 ? (u[u.count - 2], u[u.count - 1]) : nil
        func isAny(_ unit: UInt16, _ set: String) -> Bool { set.utf16.contains(unit) }
        if ends(word, with: "ao") {
            stemmed(2, "oes", "aes", "aos")
        } else if case let (a, b)? = last2, isAny(a, "aeou"), b == UInt16(UInt8(ascii: "l")) {
            stemmed(2, String(decoding: [a], as: UTF16.self) + "is")
        } else if ends(word, with: "m") {
            stemmed(1, "ns")
        } else if case let (a, b)? = last2, !isAny(a, "aeiou"), b == UInt16(UInt8(ascii: "y")) {
            stemmed(1, "ies")
        }
        if endsAsEs(word) { out.append(word + "es") }
        if !ends(word, with: "s") { out.append(word + "s") }
        return out
    }

    // Pre-1990 spellings and the form they took after the 1990 agreement, folded. Twin of `REFORM`.
    static let reform: [(String, String)] = [
        ("accao", "acao"), ("accoes", "acoes"), ("acta", "ata"), ("actas", "atas"), ("acto", "ato"),
        ("actos", "atos"), ("adoptar", "adotar"), ("baptismo", "batismo"), ("exactidao", "exatidao"),
        ("fraccao", "fracao"), ("infraccao", "infracao"), ("redaccao", "redacao"), ("activo", "ativo"), ("activa", "ativa"),
        ("activos", "ativos"), ("activas", "ativas"), ("actividade", "atividade"),
        ("actividades", "atividades"), ("actual", "atual"), ("actuais", "atuais"),
        ("actualmente", "atualmente"), ("actualizar", "atualizar"), ("actualizacao", "atualizacao"),
        ("adopcao", "adocao"), ("afectar", "afetar"), ("afectado", "afetado"),
        ("arquitecto", "arquiteto"), ("arquitecta", "arquiteta"), ("arquitectura", "arquitetura"),
        ("baptizado", "batizado"), ("coleccao", "colecao"), ("colectivo", "coletivo"),
        ("correccao", "correcao"), ("correcto", "correto"), ("correcta", "correta"),
        ("direccao", "direcao"), ("director", "diretor"), ("directora", "diretora"),
        ("directo", "direto"), ("directa", "direta"), ("directamente", "diretamente"),
        ("efectivo", "efetivo"), ("efectuar", "efetuar"), ("electrico", "eletrico"),
        ("electrica", "eletrica"), ("electricidade", "eletricidade"), ("electronico", "eletronico"),
        ("espectaculo", "espetaculo"), ("exacto", "exato"), ("exacta", "exata"),
        ("exactamente", "exatamente"), ("excepcao", "excecao"), ("excepcional", "excecional"),
        ("factura", "fatura"), ("facturas", "faturas"), ("facturacao", "faturacao"),
        ("inactivo", "inativo"), ("objectivo", "objetivo"), ("objectivos", "objetivos"),
        ("optimo", "otimo"), ("optima", "otima"), ("optimizacao", "otimizacao"),
        ("optimizar", "otimizar"), ("perspectiva", "perspetiva"), ("projecto", "projeto"),
        ("projectos", "projetos"), ("proteccao", "protecao"), ("reaccao", "reacao"),
        ("recepcao", "rececao"), ("respectivo", "respetivo"), ("seccao", "secao"),
        ("seleccao", "selecao"), ("seleccionar", "selecionar"), ("sector", "setor"),
    ]

    /// Each spelling's other, both ways. Twin of `RESPELLED`.
    static let respelled: [String: String] = {
        var out: [String: String] = [:]
        for (a, b) in reform { out[a] = b }
        for (a, b) in reform { out[b] = a }
        return out
    }()

    /// The other words a folded word stands for: its singulars and plurals,
    /// and its spelling from before or after the 1990 agreement, with theirs.
    /// None for a word under three letters. Twin of `wordVariants`.
    static func wordVariants(_ word: String) -> [String] {
        if length(word) < 3 { return [] }
        var out: [String] = []
        var seen = Set<String>()
        func add(_ w: String) { if seen.insert(w).inserted { out.append(w) } }
        let other = respelled[word]
        for w in other.map({ [word, $0] }) ?? [word] {
            add(w)
            for s in singularForms(w) {
                add(s)
                if let r = respelled[s] { add(r) }
            }
            for p in pluralForms(w) { add(p) }
        }
        return out.filter { $0 != word }
    }

    /// Whether two words are the same word, accents, case and a plural aside. Twin of `sameWord`.
    static func sameWord(_ a: String, _ b: String) -> Bool {
        let fa = singularForms(foldWord(a))
        let fb = Set(singularForms(foldWord(b)))
        return fa.contains { fb.contains($0) }
    }

    /// Whether a text's folded word holds a typed one: it starts with it, or is one of its other forms. Twin of `wordMatches`.
    static func wordMatches(_ word: String, _ typed: String, _ variants: [String]? = nil) -> Bool {
        starts(word, with: typed) || (variants ?? wordVariants(typed)).contains(word)
    }

    /// What was typed, cut into words, each with its other forms. Twin of `Typed`.
    struct Typed: Sendable {
        let words: [String]
        let variants: [[String]]
    }

    /// Twin of `typedWords`.
    static func typedWords(_ query: String) -> Typed {
        let words = searchWords(query)
        return Typed(words: words, variants: words.map(wordVariants))
    }

    /// Whether every typed word is held by one of `words`. Twin of `matchesWords`.
    static func matchesWords(_ words: [String], _ typed: Typed) -> Bool {
        typed.words.indices.allSatisfy { k in
            words.contains { wordMatches($0, typed.words[k], typed.variants[k]) }
        }
    }

    /// Whether `words` start with the typed ones, word by word, the last as a prefix. Twin of `startsWithWords`.
    static func startsWithWords(_ words: [String], _ typed: [String]) -> Bool {
        if typed.isEmpty || words.count < typed.count { return false }
        for i in 0..<(typed.count - 1) where words[i] != typed[i] { return false }
        return starts(words[typed.count - 1], with: typed[typed.count - 1])
    }

    /// Whether `words` hold the typed ones in that order, the last as a prefix. Twin of `holdsRun`.
    static func holdsRun(_ words: [String], _ typed: [String]) -> Bool {
        let last = typed.count - 1
        if last < 0 { return false }
        var i = 0
        while i + last < words.count {
            if typed.indices.allSatisfy({ k in k == last ? starts(words[i + k], with: typed[k]) : words[i + k] == typed[k] }) {
                return true
            }
            i += 1
        }
        return false
    }

    /// Whether `words` hold the typed ones in that order, each whole. Twin of `holdsInOrder`.
    static func holdsInOrder(_ words: [String], _ typed: [String]) -> Bool {
        let n = typed.count
        if n == 0 || words.count < n { return false }
        // Plain loops: a page's Unlinked mentions ask it of every row saying a name's rarest word.
        for i in 0 ... words.count - n {
            var k = 0
            while k < n && words[i + k] == typed[k] { k += 1 }
            if k == n { return true }
        }
        return false
    }

    /// Twin of `EDIT_LETTERS`.
    static let editLetters = Array("abcdefghijklmnopqrstuvwxyz0123456789")

    /// Every word one edit from a folded word of Latin letters and digits. Twin of `editsOf`.
    static func editsOf(_ word: String) -> [String] {
        guard !word.isEmpty, word.utf8.allSatisfy({ ($0 >= 0x61 && $0 <= 0x7A) || ($0 >= 0x30 && $0 <= 0x39) }) else { return [] }
        let w = Array(word)
        var out: [String] = []
        var seen = Set<String>()
        func add(_ s: [Character]) {
            let s = String(s)
            if seen.insert(s).inserted { out.append(s) }
        }
        for i in 0...w.count {
            let left = Array(w[..<i])
            let right = Array(w[i...])
            if !right.isEmpty { add(left + right.dropFirst()) }
            if right.count > 1 { add(left + [right[1], right[0]] + right.dropFirst(2)) }
            for c in editLetters {
                if !right.isEmpty { add(left + [c] + right.dropFirst()) }
                add(left + [c] + right)
            }
        }
        return out.filter { $0 != word }
    }

    /// A typed word shorter than this is never read as a typo. Twin of `TYPO_MIN_LETTERS`.
    static let typoMinLetters = 4

    /// How a name answers what was typed, best first. Twin of `WordMatch`.
    enum WordMatch: Int, Comparable, Sendable {
        case exactly = 0, namedFrom, inOrder, everyWord, typo, inside

        static func < (a: WordMatch, b: WordMatch) -> Bool { a.rawValue < b.rawValue }
    }

    /// Whether a match is one a list takes only when it has room. Twin of `isNearMatch`.
    static func isNearMatch(_ kind: WordMatch) -> Bool {
        kind == .typo || kind == .inside
    }

    /// How `words` answer what was typed by the match alone: nil when some typed word is held by none. Twin of `wordMatchOf`.
    static func wordMatchOf(_ words: [String], _ typed: Typed) -> WordMatch? {
        let t = typed.words
        if t.isEmpty { return nil }
        if words == t { return .exactly }
        if startsWithWords(words, t) { return .namedFrom }
        if !matchesWords(words, typed) { return nil }
        return t.count > 1 && holdsRun(words, t) ? .inOrder : .everyWord
    }

    /// Items held in memory ranked by the rule, best first, each with how it matched. Twin of `rankByWords`.
    static func rankByWords<T>(_ items: [T], _ query: String, _ nameOf: (T) -> String, room: Int = .max) -> [(item: T, match: WordMatch?)] {
        rankByNames(items, query, { [searchWords(nameOf($0))] }, room: room)
    }

    /// `rankByWords` for items with several names, each given as its words. Twin of `rankByNames`.
    static func rankByNames<T>(_ items: [T], _ query: String, _ namesOf: (T) -> [[String]], room: Int = .max) -> [(item: T, match: WordMatch?)] {
        let typed = typedWords(query)
        if typed.words.isEmpty { return items.map { (item: $0, match: nil) } }
        var found: [(item: T, i: Int, name: Int, match: WordMatch)] = []
        var rest: [(item: T, i: Int, names: [[String]])] = []
        for (i, item) in items.enumerated() {
            let names = namesOf(item)
            var matched = false
            for name in names.indices {
                if let match = wordMatchOf(names[name], typed) {
                    found.append((item, i, name, match))
                    matched = true
                    break
                }
            }
            if !matched { rest.append((item, i, names)) }
        }
        if found.count < room && !rest.isEmpty {
            var dictionary = Set<String>()
            for item in items { for words in namesOf(item) { for w in words { dictionary.insert(w) } } }
            func held(_ t: String, _ k: Int) -> Bool { dictionary.contains { wordMatches($0, t, typed.variants[k]) } }
            let meant: [[String]] = typed.words.enumerated().map { k, t in
                held(t, k) ? [t] : length(t) >= typoMinLetters ? editsOf(t).filter { dictionary.contains($0) } : []
            }
            let typo = meant.allSatisfy { !$0.isEmpty } && meant.enumerated().contains { k, m in m[0] != typed.words[k] }
            for n in rest {
                let words = n.names.count == 1 ? n.names[0] : n.names.flatMap { $0 }
                let name = n.names.count
                if typo && meant.allSatisfy({ m in m.contains { t in words.contains { starts($0, with: t) } } }) {
                    found.append((n.item, n.i, name, .typo))
                } else if typed.words.enumerated().allSatisfy({ k, t in
                    words.contains { w in wordMatches(w, t, typed.variants[k]) || (length(t) >= 3 && indexOf(w, t) >= 0) }
                }) {
                    found.append((n.item, n.i, name, .inside))
                }
            }
        }
        func near(_ m: WordMatch) -> Int { isNearMatch(m) ? 1 : 0 }
        return found
            .sorted { a, b in
                (near(a.match), a.name, a.match.rawValue, a.i) < (near(b.match), b.name, b.match.rawValue, b.i)
            }
            .map { (item: $0.item, match: $0.match) }
    }

    /// Where `text` shows what was typed: [start, end) UTF-16 offsets, in order. Twin of `matchRanges`.
    static func matchRanges(_ text: String, _ query: String, _ near: [String] = []) -> [Range<Int>] {
        let typed = searchWords(query)
        if typed.isEmpty { return [] }
        let units = Array(text.utf16)
        let words = wordsAt(text)
        var out: [Range<Int>] = []
        // The typed words in order, whole, the last as a prefix.
        if typed.count > 1 {
            var i = 0
            while i + typed.count <= words.count {
                let run = words[i..<(i + typed.count)]
                let holds = run.enumerated().allSatisfy { k, w in
                    k == typed.count - 1 ? starts(w.word, with: typed[k]) : w.word == typed[k]
                }
                if holds {
                    out.append(run.first!.start..<prefixEnd(units, run.last!, typed.last!))
                    i += typed.count - 1
                }
                i += 1
            }
        }
        let long = typed.filter { length($0) >= 3 }
        let wanted = long.isEmpty ? typed : long
        var variants: [String: [String]] = [:]
        for t in wanted where variants[t] == nil { variants[t] = wordVariants(t) }
        func inRun(_ w: WordAt) -> Bool { out.contains { w.start >= $0.lowerBound && w.start < $0.upperBound } }
        let startsSome = Set(wanted.filter { t in words.contains { starts($0.word, with: t) || variants[t]!.contains($0.word) } })
        var marks: [Range<Int>] = []
        for w in words {
            if inRun(w) { continue }
            var prefix: String?
            for t in wanted where starts(w.word, with: t) {
                if prefix == nil || length(t) > length(prefix!) { prefix = t }
            }
            if let prefix {
                marks.append(w.start..<prefixEnd(units, w, prefix))
                continue
            }
            if wanted.contains(where: { variants[$0]!.contains(w.word) }) || near.contains(w.word) {
                marks.append(w.start..<w.end)
                continue
            }
            for t in wanted {
                if startsSome.contains(t) || length(t) < 3 { continue }
                let at = indexOf(w.word, t)
                if at > 0 { marks.append(insideRange(units, w, at, length(t))) }
            }
        }
        // JavaScript's sort is stable: equal starts keep their order.
        return (out + marks).enumerated()
            .sorted { ($0.element.lowerBound, $0.offset) < ($1.element.lowerBound, $1.offset) }
            .map(\.element)
    }

    /// The scalars of a stretch of UTF-16 units, as JavaScript's `for…of` walks them.
    private static func scalars(_ units: [UInt16], _ from: Int, _ to: Int) -> String.UnicodeScalarView {
        String(decoding: units[from..<to], as: UTF16.self).unicodeScalars
    }

    /// The end of `prefix`'s letters at the start of `w`, whose letters may fold to fewer. Twin of `prefixEnd`.
    static func prefixEnd(_ units: [UInt16], _ w: WordAt, _ prefix: String) -> Int {
        var end = w.start
        var folded = 0
        let wanted = length(prefix)
        for s in scalars(units, w.start, w.end) {
            if folded >= wanted { break }
            folded += length(foldWord(String(s)))
            end += s.utf16.count
        }
        // The marks after the last letter belong to it.
        while end < w.end, let s = Unicode.Scalar(units[end]), isMark(s) { end += 1 }
        return end
    }

    /// The range of `length` folded letters from folded offset `at` inside `w`. Twin of `insideRange`.
    static func insideRange(_ units: [UInt16], _ w: WordAt, _ at: Int, _ length: Int) -> Range<Int> {
        var start = -1
        var folded = 0
        var pos = w.start
        for s in scalars(units, w.start, w.end) {
            if start == -1 && folded >= at { start = pos }
            if start != -1 && folded >= at + length { break }
            folded += self.length(foldWord(String(s)))
            pos += s.utf16.count
        }
        return (start == -1 ? w.start : start)..<pos
    }
}
