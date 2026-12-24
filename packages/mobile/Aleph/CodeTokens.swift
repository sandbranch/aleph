import SwiftUI

// A code block coloured by its language (backlog #1781), as the desktop does
// (`packages/desktop/src/lib/code-highlight.ts`): the same eight colours, from
// its `--code-*` tokens. The desktop's highlight.js finds the tokens; this is a
// small scanner for the same sixteen languages, which finds the ones that
// carry the colour (comments, strings, numbers, keywords, names after
// `def`/`func`/`class`, built-in types, attributes, meta lines). A language it
// doesn't know draws as plain code, and so does one the snapshot names none for.

/// The eight colours highlight.js's scopes fold into on the desktop.
nonisolated enum CodeColor: CaseIterable, Sendable {
    case keyword, string, number, comment, title, type, attr, meta

    var ink: Color {
        switch self {
        case .keyword: Color(light: 0xcf222e, dark: 0xff7b72)
        case .string: Color(light: 0x0a3069, dark: 0xa5d6ff)
        case .number: Color(light: 0x0550ae, dark: 0x79c0ff)
        case .comment: Color(light: 0x636c76, dark: 0x8b949e)
        case .title: Color(light: 0x7340d0, dark: 0xd2a8ff)
        case .type: Color(light: 0x953800, dark: 0xffa657)
        case .attr: Color(light: 0x116329, dark: 0x7ee787)
        case .meta: Color(light: 0x424a53, dark: 0xb1bac4)
        }
    }
}

/// A stretch of the code, in unicode scalars, and its colour.
nonisolated struct CodeToken: Equatable, Sendable {
    var start: Int
    var end: Int
    var color: CodeColor
}

nonisolated enum CodeTokens {
    /// The languages coloured: the snapshot's `codeLanguage`, the desktop's highlight.js ids.
    static let languages: Set<String> = [
        "bash", "c", "cpp", "css", "go", "java", "javascript", "json", "lisp", "markdown",
        "python", "rust", "sql", "typescript", "xml", "yaml",
    ]

    /// `code` coloured, or nil for a language not coloured.
    static func attributed(_ code: String, language: String?) -> AttributedString? {
        guard let language, languages.contains(language) else { return nil }
        let scalars = Array(code.unicodeScalars)
        let found = tokens(scalars, language: language)
        var out = AttributedString()
        var at = 0
        func add(_ from: Int, _ to: Int, _ color: CodeColor?) {
            guard to > from else { return }
            var piece = AttributedString(String(String.UnicodeScalarView(scalars[from..<to])))
            if let color { piece.foregroundColor = color.ink }
            out += piece
        }
        for t in found where t.start >= at && t.end <= scalars.count {
            add(at, t.start, nil)
            add(t.start, t.end, t.color)
            at = t.end
        }
        add(at, scalars.count, nil)
        return out
    }

    /// The tokens of `code` in `language`, in order and apart; none for a language not coloured.
    static func tokens(_ code: String, language: String) -> [CodeToken] {
        tokens(Array(code.unicodeScalars), language: language)
    }

    static func tokens(_ s: [Unicode.Scalar], language: String) -> [CodeToken] {
        switch language {
        case "xml": return markup(s)
        case "css": return css(s)
        case "markdown": return markdown(s)
        case "yaml": return yaml(s)
        default:
            guard let spec = specs[language] else { return [] }
            return generic(s, spec)
        }
    }

    // MARK: The scanner for the languages written as code

    struct Spec: Sendable {
        var lineComments: [String] = []
        var blockComment: (String, String)? = nil
        /// Characters that open a string, one line unless the quote is in `multiline`.
        var quotes: Set<Character> = ["\"", "'"]
        var multiline: Set<Character> = []
        var tripleQuotes = false
        var stringPrefixes = false
        var keywords: Set<String> = []
        var literals: Set<String> = []
        var types: Set<String> = []
        /// A word after one of these is a name: `def run`, `func run`.
        var namers: Set<String> = []
        var caseless = false
        /// `#` at a line's start runs to its end: C's preprocessor.
        var preprocessor = false
        var shellVariables = false
        var decorators = false
        var macros = false
        var lifetimes = false
        /// A string followed by `:` is a key (JSON).
        var keys = false
        var dollarIdent = false
    }

    private static func words(_ s: String) -> Set<String> { Set(s.split(separator: " ").map(String.init)) }

    private static let cKeywords = "auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while"
    private static let cTypes = "int char short long float double void unsigned signed size_t bool uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t FILE"
    private static let cppKeywords = cKeywords + " class namespace template typename public private protected virtual override final new delete this using try catch throw operator explicit friend constexpr noexcept static_cast dynamic_cast reinterpret_cast const_cast mutable nullptr_t auto decltype"
    private static let jsKeywords = "break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new of return super switch this throw try typeof var void while with yield async await static get set from as"
    private static let jsTypes = "Array Object String Number Boolean Map Set Promise Date Error RegExp JSON Math console window document Symbol BigInt Function"
    private static let tsKeywords = jsKeywords + " interface type enum implements namespace abstract declare readonly private public protected keyof is infer satisfies"
    private static let tsTypes = jsTypes + " string number boolean any unknown never void object bigint symbol Record Partial Required Pick Omit"

    private static let specs: [String: Spec] = [
        "bash": Spec(
            lineComments: ["#"], quotes: ["\"", "'", "`"], multiline: ["\"", "'", "`"],
            keywords: words("if then else elif fi for while until do done case esac in function select time return exit break continue local export readonly declare unset shift set"),
            types: words("echo cd ls grep sed awk cat printf test read eval exec source alias mkdir rm cp mv touch chmod curl git sudo kill wait trap"),
            shellVariables: true
        ),
        "c": Spec(
            lineComments: ["//"], blockComment: ("/*", "*/"),
            keywords: words(cKeywords), literals: words("NULL true false"), types: words(cTypes), preprocessor: true
        ),
        "cpp": Spec(
            lineComments: ["//"], blockComment: ("/*", "*/"),
            keywords: words(cppKeywords), literals: words("NULL nullptr true false"), types: words(cTypes + " string vector map set unique_ptr shared_ptr std"),
            namers: words("class struct namespace enum"), preprocessor: true
        ),
        "go": Spec(
            lineComments: ["//"], blockComment: ("/*", "*/"), quotes: ["\"", "'", "`"], multiline: ["`"],
            keywords: words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var"),
            literals: words("true false nil iota"),
            types: words("bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any append cap clear close copy delete len make new panic print println recover"),
            namers: words("func type")
        ),
        "java": Spec(
            lineComments: ["//"], blockComment: ("/*", "*/"), tripleQuotes: true,
            keywords: words("abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while var record sealed permits yield"),
            literals: words("true false null"),
            types: words("boolean byte char double float int long short void String Object Integer Long Double List Map Set Optional System"),
            namers: words("class interface enum record"), decorators: true
        ),
        "javascript": Spec(
            lineComments: ["//"], blockComment: ("/*", "*/"), quotes: ["\"", "'", "`"], multiline: ["`"],
            keywords: words(jsKeywords), literals: words("true false null undefined NaN Infinity"), types: words(jsTypes),
            namers: words("function class"), dollarIdent: true
        ),
        "typescript": Spec(
            lineComments: ["//"], blockComment: ("/*", "*/"), quotes: ["\"", "'", "`"], multiline: ["`"],
            keywords: words(tsKeywords), literals: words("true false null undefined NaN Infinity"), types: words(tsTypes),
            namers: words("function class interface type enum namespace"), decorators: true, dollarIdent: true
        ),
        "json": Spec(
            quotes: ["\""], literals: words("true false null"), keys: true
        ),
        "lisp": Spec(
            lineComments: [";"], blockComment: ("#|", "|#"), quotes: ["\""], multiline: ["\""],
            keywords: words("defun defvar defmacro defconst defcustom defgroup defsubst defalias defstruct defclass defgeneric defmethod let let* lambda if cond when unless progn setq setf require provide and or not while dolist dotimes condition-case save-excursion interactive"),
            literals: words("t nil"), namers: words("defun defvar defmacro defconst defcustom defgroup defsubst defalias defstruct defclass defgeneric defmethod")
        ),
        "python": Spec(
            lineComments: ["#"], tripleQuotes: true, stringPrefixes: true,
            keywords: words("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case"),
            literals: words("True False None"),
            types: words("print len range int str float bool list dict set tuple type object super self cls isinstance open enumerate zip map filter sorted sum min max abs input"),
            namers: words("def class"), decorators: true
        ),
        "rust": Spec(
            lineComments: ["//"], blockComment: ("/*", "*/"),
            keywords: words("as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while"),
            literals: words("true false None Some Ok Err"),
            types: words("i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box Rc Arc HashMap HashSet"),
            namers: words("fn struct enum trait type mod"), macros: true, lifetimes: true
        ),
        "sql": Spec(
            lineComments: ["--"], blockComment: ("/*", "*/"), quotes: ["'", "\""], multiline: ["'", "\""],
            keywords: words("select from where and or not in is null as join inner outer left right full cross on group by order having limit offset insert into values update set delete create table alter drop index view primary key foreign references unique default distinct union all case when then else end exists between like with returning begin commit rollback"),
            literals: words("true false null"),
            types: words("int integer bigint smallint text varchar char boolean bool date timestamp time float double real numeric decimal serial uuid json blob count sum avg min max coalesce now"),
            namers: words("table view index"), caseless: true
        ),
    ]

    private static func isIdentStart(_ c: Unicode.Scalar, _ spec: Spec) -> Bool {
        c == "_" || (spec.dollarIdent && c == "$") || (c.properties.isAlphabetic && c.value < 0x250)
    }

    private static func isIdent(_ c: Unicode.Scalar, _ spec: Spec) -> Bool {
        isIdentStart(c, spec) || (c.value >= 48 && c.value <= 57) || (spec.lineComments == [";"] && (c == "-" || c == "*" || c == "?" || c == "!"))
    }

    private static func isDigit(_ c: Unicode.Scalar) -> Bool { c.value >= 48 && c.value <= 57 }

    private static func hasPrefix(_ s: [Unicode.Scalar], _ at: Int, _ p: String) -> Bool {
        var i = at
        for c in p.unicodeScalars {
            if i >= s.count || s[i] != c { return false }
            i += 1
        }
        return true
    }

    private static func lineEnd(_ s: [Unicode.Scalar], from: Int) -> Int {
        var i = from
        while i < s.count, s[i] != "\n" { i += 1 }
        return i
    }

    /// The end of a string opened at `at` (its opening quote's index), the closing quote included.
    private static func stringEnd(_ s: [Unicode.Scalar], at: Int, multiline: Bool) -> Int {
        let quote = s[at]
        var i = at + 1
        while i < s.count {
            if s[i] == "\\" { i += 2; continue }
            if s[i] == quote { return i + 1 }
            if s[i] == "\n", !multiline { return i }
            i += 1
        }
        return s.count
    }

    private static func generic(_ s: [Unicode.Scalar], _ spec: Spec) -> [CodeToken] {
        var out: [CodeToken] = []
        var i = 0
        var lastWord = ""
        var lineStart = true
        func add(_ from: Int, _ to: Int, _ color: CodeColor) { out.append(CodeToken(start: from, end: to, color: color)) }
        while i < s.count {
            let c = s[i]
            if c == "\n" { lineStart = true; i += 1; continue }
            if c == " " || c == "\t" || c == "\r" { i += 1; continue }
            defer { if i > 0, i <= s.count, s[i - 1] != "\n" { lineStart = false } }
            if spec.preprocessor, lineStart, c == "#" {
                var end = lineEnd(s, from: i)
                while end < s.count, end > i, s[end - 1] == "\\" { end = lineEnd(s, from: end + 1) }
                add(i, end, .meta)
                i = end
                continue
            }
            if let block = spec.blockComment, hasPrefix(s, i, block.0) {
                var end = i + block.0.unicodeScalars.count
                while end < s.count, !hasPrefix(s, end, block.1) { end += 1 }
                end = min(s.count, end + block.1.unicodeScalars.count)
                add(i, end, .comment)
                i = end
                continue
            }
            if spec.lineComments.contains(where: { hasPrefix(s, i, $0) }) {
                if spec.shellVariables, hasPrefix(s, i, "#!"), i == 0 {
                    let end = lineEnd(s, from: i)
                    add(i, end, .meta)
                    i = end
                    continue
                }
                let end = lineEnd(s, from: i)
                add(i, end, .comment)
                i = end
                continue
            }
            if spec.tripleQuotes, c == "\"" || c == "'", hasPrefix(s, i, String(repeating: String(c), count: 3)) {
                var end = i + 3
                while end < s.count, !hasPrefix(s, end, String(repeating: String(c), count: 3)) { end += s[end] == "\\" ? 2 : 1 }
                end = min(s.count, end + 3)
                add(i, end, .string)
                i = end
                continue
            }
            if spec.lifetimes, c == "'", i + 2 < s.count, isIdentStart(s[i + 1], spec), s[i + 2] != "'" {
                var end = i + 1
                while end < s.count, isIdent(s[end], spec) { end += 1 }
                add(i, end, .number)
                i = end
                continue
            }
            if spec.quotes.contains(Character(c)) {
                let end = stringEnd(s, at: i, multiline: spec.multiline.contains(Character(c)))
                var isKey = false
                if spec.keys {
                    var k = end
                    while k < s.count, s[k] == " " || s[k] == "\t" || s[k] == "\n" || s[k] == "\r" { k += 1 }
                    isKey = k < s.count && s[k] == ":"
                }
                add(i, end, isKey ? .attr : .string)
                i = end
                continue
            }
            if isDigit(c) || (c == "." && i + 1 < s.count && isDigit(s[i + 1]) && !spec.keys) || (spec.keys && c == "-" && i + 1 < s.count && isDigit(s[i + 1])) {
                var end = i + 1
                while end < s.count {
                    let d = s[end]
                    if isIdent(d, spec) || isDigit(d) { end += 1 }
                    else if d == ".", end + 1 < s.count, isDigit(s[end + 1]) { end += 1 }
                    else if (d == "+" || d == "-"), s[end - 1] == "e" || s[end - 1] == "E", !(s[i] == "0" && end > i + 1 && (s[i + 1] == "x" || s[i + 1] == "X")) { end += 1 }
                    else { break }
                }
                add(i, end, .number)
                i = end
                continue
            }
            if spec.shellVariables, c == "$", i + 1 < s.count {
                var end = i + 1
                if s[end] == "{" {
                    while end < s.count, s[end] != "}", s[end] != "\n" { end += 1 }
                    end = min(s.count, end + 1)
                } else if s[end] == "(" {
                    i += 1
                    continue
                } else {
                    while end < s.count, isIdent(s[end], spec) || isDigit(s[end]) || "@*#?!$-".unicodeScalars.contains(s[end]) && end == i + 1 { end += 1 }
                }
                if end > i + 1 { add(i, end, .attr) }
                i = max(end, i + 1)
                continue
            }
            if spec.decorators, c == "@", i + 1 < s.count, isIdentStart(s[i + 1], spec) {
                var end = i + 1
                while end < s.count, isIdent(s[end], spec) || s[end] == "." { end += 1 }
                add(i, end, .meta)
                i = end
                continue
            }
            if spec.lineComments == [";"], c == ":" || c == "'", i + 1 < s.count, isIdentStart(s[i + 1], spec) {
                var end = i + 1
                while end < s.count, isIdent(s[end], spec) { end += 1 }
                add(i, end, .number)
                i = end
                continue
            }
            if isIdentStart(c, spec) {
                var end = i + 1
                while end < s.count, isIdent(s[end], spec) { end += 1 }
                if spec.stringPrefixes, end - i <= 2, end < s.count, s[end] == "\"" || s[end] == "'",
                   s[i..<end].allSatisfy({ "rRbBfFuU".unicodeScalars.contains($0) }) {
                    let quote = s[end]
                    let triple = hasPrefix(s, end, String(repeating: String(quote), count: 3))
                    var close: Int
                    if triple {
                        close = end + 3
                        while close < s.count, !hasPrefix(s, close, String(repeating: String(quote), count: 3)) { close += s[close] == "\\" ? 2 : 1 }
                        close = min(s.count, close + 3)
                    } else {
                        close = stringEnd(s, at: end, multiline: false)
                    }
                    add(i, close, .string)
                    i = close
                    continue
                }
                var word = String(String.UnicodeScalarView(s[i..<end]))
                if spec.caseless { word = word.lowercased() }
                if spec.macros, end < s.count, s[end] == "!", end + 1 >= s.count || s[end + 1] != "=" {
                    add(i, end + 1, .type)
                    end += 1
                } else if spec.namers.contains(lastWord) && !spec.keywords.contains(word) {
                    add(i, end, .title)
                } else if spec.keywords.contains(word) {
                    add(i, end, .keyword)
                } else if spec.literals.contains(word) {
                    add(i, end, .number)
                } else if spec.types.contains(word) {
                    add(i, end, .type)
                }
                lastWord = word
                i = end
                continue
            }
            i += 1
        }
        return out
    }

    // MARK: HTML and XML

    private static func markup(_ s: [Unicode.Scalar]) -> [CodeToken] {
        var out: [CodeToken] = []
        var i = 0
        func add(_ from: Int, _ to: Int, _ color: CodeColor) { out.append(CodeToken(start: from, end: to, color: color)) }
        func isName(_ c: Unicode.Scalar) -> Bool { c.properties.isAlphabetic || isDigit(c) || c == "-" || c == "_" || c == ":" || c == "." }
        while i < s.count {
            if hasPrefix(s, i, "<!--") {
                var end = i + 4
                while end < s.count, !hasPrefix(s, end, "-->") { end += 1 }
                end = min(s.count, end + 3)
                add(i, end, .comment)
                i = end
            } else if hasPrefix(s, i, "<!") || hasPrefix(s, i, "<?") {
                var end = i
                while end < s.count, s[end] != ">" { end += 1 }
                end = min(s.count, end + 1)
                add(i, end, .meta)
                i = end
            } else if s[i] == "<", i + 1 < s.count, s[i + 1] == "/" || isName(s[i + 1]) {
                var j = i + (s[i + 1] == "/" ? 2 : 1)
                let nameStart = j
                while j < s.count, isName(s[j]) { j += 1 }
                if j > nameStart { add(nameStart, j, .keyword) }
                // The attributes, up to the tag's end.
                while j < s.count, s[j] != ">" {
                    if s[j] == "\"" || s[j] == "'" {
                        let end = stringEnd(s, at: j, multiline: true)
                        add(j, end, .string)
                        j = end
                    } else if isName(s[j]) {
                        let start = j
                        while j < s.count, isName(s[j]) { j += 1 }
                        add(start, j, .attr)
                        // An address or a word written with no quotes.
                        if j + 1 < s.count, s[j] == "=", s[j + 1] != "\"", s[j + 1] != "'" {
                            var end = j + 1
                            while end < s.count, s[end] != " ", s[end] != ">", s[end] != "\n" { end += 1 }
                            add(j + 1, end, .string)
                            j = end
                        }
                    } else {
                        j += 1
                    }
                }
                i = min(s.count, j + 1)
            } else if s[i] == "&" {
                var end = i + 1
                while end < s.count, s[end].properties.isAlphabetic || isDigit(s[end]) || s[end] == "#", end - i < 10 { end += 1 }
                if end < s.count, s[end] == ";" { add(i, end + 1, .string); i = end + 1 } else { i += 1 }
            } else {
                i += 1
            }
        }
        return out
    }

    // MARK: CSS

    private static func css(_ s: [Unicode.Scalar]) -> [CodeToken] {
        var out: [CodeToken] = []
        var i = 0
        func add(_ from: Int, _ to: Int, _ color: CodeColor) { out.append(CodeToken(start: from, end: to, color: color)) }
        func isName(_ c: Unicode.Scalar) -> Bool { c.properties.isAlphabetic || isDigit(c) || c == "-" || c == "_" }
        /// A selector, in a rule or an at-rule's block: a `{` comes before any `;` or `}`.
        func inSelector(_ from: Int) -> Bool {
            var k = from
            while k < s.count {
                if s[k] == "{" { return true }
                if s[k] == ";" || s[k] == "}" { return false }
                k += 1
            }
            return true
        }
        while i < s.count {
            let c = s[i]
            if hasPrefix(s, i, "/*") {
                var end = i + 2
                while end < s.count, !hasPrefix(s, end, "*/") { end += 1 }
                end = min(s.count, end + 2)
                add(i, end, .comment)
                i = end
            } else if c == "\"" || c == "'" {
                let end = stringEnd(s, at: i, multiline: false)
                add(i, end, .string)
                i = end
            } else if c == "@" {
                var end = i + 1
                while end < s.count, isName(s[end]) { end += 1 }
                add(i, end, .keyword)
                i = end
            } else if c == "#", !inSelector(i) {
                var end = i + 1
                while end < s.count, s[end].properties.isASCIIHexDigit { end += 1 }
                add(i, end, .number)
                i = end
            } else if (c == "." || c == "#"), inSelector(i), i + 1 < s.count, isName(s[i + 1]) {
                var end = i + 1
                while end < s.count, isName(s[end]) { end += 1 }
                add(i, end, .attr)
                i = end
            } else if c == ":", inSelector(i), i + 1 < s.count {
                var end = i + 1
                while end < s.count, isName(s[end]) || s[end] == ":" { end += 1 }
                add(i, end, .string)
                i = end
            } else if isDigit(c) || (c == "." && i + 1 < s.count && isDigit(s[i + 1])) {
                var end = i + 1
                while end < s.count, isDigit(s[end]) || s[end] == "." || s[end].properties.isAlphabetic || s[end] == "%" { end += 1 }
                add(i, end, .number)
                i = end
            } else if isName(c) {
                var end = i + 1
                while end < s.count, isName(s[end]) { end += 1 }
                if inSelector(i) {
                    add(i, end, .keyword)
                } else {
                    var k = end
                    while k < s.count, s[k] == " " { k += 1 }
                    if k < s.count, s[k] == ":" { add(i, end, .attr) }
                }
                i = end
            } else if c == "!", hasPrefix(s, i, "!important") {
                add(i, i + 10, .meta)
                i += 10
            } else {
                i += 1
            }
        }
        return out
    }

    // MARK: Markdown

    private static func markdown(_ s: [Unicode.Scalar]) -> [CodeToken] {
        var out: [CodeToken] = []
        var start = 0
        func add(_ from: Int, _ to: Int, _ color: CodeColor) { if to > from { out.append(CodeToken(start: from, end: to, color: color)) } }
        var fenced = false
        while start <= s.count {
            let end = lineEnd(s, from: start)
            var first = start
            while first < end, s[first] == " " { first += 1 }
            let line = s[first..<end]
            if hasPrefix(s, first, "```") {
                fenced.toggle()
                add(start, end, .string)
            } else if fenced {
                add(start, end, .string)
            } else if s[first..<end].first == "#", let after = line.firstIndex(where: { $0 != "#" }), after - first <= 6, s[after] == " " {
                add(start, end, .title)
            } else if s[first..<end].first == ">" {
                add(start, end, .comment)
            } else {
                var i = first
                if let marker = line.first, marker == "-" || marker == "*" || marker == "+", line.count > 1, s[first + 1] == " " {
                    add(first, first + 1, .meta)
                    i = first + 1
                } else if let digits = line.firstIndex(where: { !isDigit($0) }), digits > first, s[digits] == ".", digits + 1 < end, s[digits + 1] == " " {
                    add(first, digits + 1, .meta)
                    i = digits + 1
                }
                inline(s, from: i, to: end, add)
            }
            start = end + 1
        }
        return out
    }

    /// Inline code, and a link's text and address.
    private static func inline(_ s: [Unicode.Scalar], from: Int, to: Int, _ add: (Int, Int, CodeColor) -> Void) {
        var i = from
        while i < to {
            if s[i] == "`" {
                var end = i + 1
                while end < to, s[end] != "`" { end += 1 }
                if end < to { add(i, end + 1, .string); i = end + 1; continue }
            } else if s[i] == "[" {
                var close = i + 1
                while close < to, s[close] != "]" { close += 1 }
                if close + 1 < to, s[close + 1] == "(" {
                    var end = close + 2
                    while end < to, s[end] != ")" { end += 1 }
                    if end < to {
                        add(i, close + 1, .string)
                        add(close + 1, end + 1, .meta)
                        i = end + 1
                        continue
                    }
                }
            }
            i += 1
        }
    }

    // MARK: YAML

    private static func yaml(_ s: [Unicode.Scalar]) -> [CodeToken] {
        var out: [CodeToken] = []
        var start = 0
        func add(_ from: Int, _ to: Int, _ color: CodeColor) { if to > from { out.append(CodeToken(start: from, end: to, color: color)) } }
        let literals = words("true false null yes no on off True False Null ~")
        /// A value from `from`: a string, a number, a literal, an anchor or a comment.
        func value(_ from: Int, _ end: Int) {
            var i = from
            while i < end {
                let c = s[i]
                if c == " " || c == "\t" { i += 1; continue }
                if c == "#", i == from || s[i - 1] == " " { add(i, end, .comment); return }
                if c == "\"" || c == "'" {
                    let close = min(end, stringEnd(s, at: i, multiline: false))
                    add(i, close, .string)
                    i = close
                    continue
                }
                if c == "&" || c == "*" || c == "!" {
                    var j = i + 1
                    while j < end, s[j] != " " { j += 1 }
                    add(i, j, .meta)
                    i = j
                    continue
                }
                var j = i
                while j < end, s[j] != " ", s[j] != ",", s[j] != "]", s[j] != "}" { j += 1 }
                if j == i { i += 1; continue }
                let word = String(String.UnicodeScalarView(s[i..<j]))
                if literals.contains(word) { add(i, j, .number) }
                else if Double(word) != nil || word.hasPrefix("0x") && Int(word.dropFirst(2), radix: 16) != nil { add(i, j, .number) }
                i = j
            }
        }
        while start <= s.count {
            let end = lineEnd(s, from: start)
            var i = start
            while i < end, s[i] == " " { i += 1 }
            if hasPrefix(s, i, "---") || hasPrefix(s, i, "...") {
                add(i, i + 3, .meta)
                value(i + 3, end)
            } else if i < end, s[i] == "#" {
                add(i, end, .comment)
            } else {
                if i < end, s[i] == "-", i + 1 >= end || s[i + 1] == " " {
                    add(i, i + 1, .meta)
                    i += 1
                    while i < end, s[i] == " " { i += 1 }
                }
                // A key: a word or a quoted string, then a colon that ends the word.
                var k = i
                if k < end, s[k] == "\"" || s[k] == "'" { k = min(end, stringEnd(s, at: k, multiline: false)) }
                else { while k < end, s[k] != ":" || (k + 1 < end && s[k + 1] != " "), s[k] != "#" { k += 1 } }
                if k < end, s[k] == ":", k + 1 >= end || s[k + 1] == " " {
                    add(i, k, .attr)
                    value(k + 1, end)
                } else {
                    value(i, end)
                }
            }
            start = end + 1
        }
        return out
    }
}
