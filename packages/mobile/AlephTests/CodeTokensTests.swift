import Foundation
import Testing
@testable import Aleph

// A code block coloured by its language (backlog #1781): the scanner finds the
// tokens the desktop's highlight.js colours, in the desktop's eight colours.
// Each language has one test over a few lines of invented code.

private func found(_ code: String, _ language: String) -> [String] {
    let scalars = Array(code.unicodeScalars)
    return CodeTokens.tokens(code, language: language).map {
        "\(String(String.UnicodeScalarView(scalars[$0.start..<$0.end]))):\($0.color)"
    }
}

@Test func pythonColoursKeywordsNamesStringsAndComments() {
    let got = found("@cache\ndef total(xs):  # sum\n    return len(xs) + 0x1f if f\"a{1}\" else None", "python")
    #expect(got == ["@cache:meta", "def:keyword", "total:title", "# sum:comment", "return:keyword", "len:type", "0x1f:number", "if:keyword", "f\"a{1}\":string", "else:keyword", "None:number"])
}

@Test func bashColoursVariablesStringsAndTheShebang() {
    let got = found("#!/bin/sh\n# note\nif [ -f \"$HOME/a\" ]; then echo ${NAME} $1; fi", "bash")
    #expect(got == ["#!/bin/sh:meta", "# note:comment", "if:keyword", "\"$HOME/a\":string", "then:keyword", "echo:type", "${NAME}:attr", "$1:attr", "fi:keyword"])
}

@Test func cAndCppColourThePreprocessorTypesAndBlockComments() {
    #expect(found("#include <stdio.h>\nint main(void) { /* hi */ return 0; }", "c")
        == ["#include <stdio.h>:meta", "int:type", "void:type", "/* hi */:comment", "return:keyword", "0:number"])
    #expect(found("class Box { // one\n  nullptr; }", "cpp") == ["class:keyword", "Box:title", "// one:comment", "nullptr:number"])
}

@Test func cssColoursSelectorsPropertiesAndValues() {
    let got = found("@media print { .card:hover { color: #1a2b3c; margin: 4px; } } /* x */", "css")
    #expect(got == ["@media:keyword", "print:keyword", ".card:attr", ":hover:string", "color:attr", "#1a2b3c:number", "margin:attr", "4px:number", "/* x */:comment"])
}

@Test func goColoursKeywordsTypesAndRawStrings() {
    let got = found("func Run(n int) error {\n\treturn nil // done\n}\nvar s = `a\nb`", "go")
    #expect(got == ["func:keyword", "Run:title", "int:type", "error:type", "return:keyword", "nil:number", "// done:comment", "var:keyword", "`a\nb`:string"])
}

@Test func javaColoursAnnotationsClassesAndStrings() {
    let got = found("@Override\npublic class Main { String s = \"x\"; int n = 12; }", "java")
    #expect(got == ["@Override:meta", "public:keyword", "class:keyword", "Main:title", "String:type", "\"x\":string", "int:type", "12:number"])
}

@Test func javascriptColoursTemplatesAndLiterals() {
    let got = found("const f = async (x) => `a ${x}`; // go\nreturn true", "javascript")
    #expect(got == ["const:keyword", "async:keyword", "`a ${x}`:string", "// go:comment", "return:keyword", "true:number"])
}

@Test func typescriptAddsItsTypesAndKeywords() {
    let got = found("interface Pt { x: number }\nexport type Id = string | undefined", "typescript")
    #expect(got == ["interface:keyword", "Pt:title", "number:type", "export:keyword", "type:keyword", "Id:title", "string:type", "undefined:number"])
}

@Test func jsonColoursKeysApartFromStringValues() {
    let got = found("{\"a\": \"b\", \"n\": -1.5e3, \"ok\": true, \"z\": null}", "json")
    #expect(got == ["\"a\":attr", "\"b\":string", "\"n\":attr", "-1.5e3:number", "\"ok\":attr", "true:number", "\"z\":attr", "null:number"])
}

@Test func lispColoursDefinitionsSymbolsAndComments() {
    let got = found("; init\n(defun my-run (x) \"doc\" (when x :on 'sym 3))", "lisp")
    #expect(got == ["; init:comment", "defun:keyword", "my-run:title", "\"doc\":string", "when:keyword", ":on:number", "'sym:number", "3:number"])
}

@Test func markdownColoursHeadingsQuotesListsCodeAndLinks() {
    let got = found("# Title\n> said\n- item `x` and [a](http://e.org)\n1. one\n```\ncode\n```", "markdown")
    #expect(got == ["# Title:title", "> said:comment", "-:meta", "`x`:string", "[a]:string", "(http://e.org):meta", "1.:meta", "```:string", "code:string", "```:string"])
}

@Test func rustColoursMacrosLifetimesAndNames() {
    let got = found("fn first<'a>(v: &'a Vec<i32>) -> Option<&'a i32> { println!(\"{}\", 1); None }", "rust")
    #expect(got == ["fn:keyword", "first:title", "'a:number", "'a:number", "Vec:type", "i32:type", "Option:type", "'a:number", "i32:type", "println!:type", "\"{}\":string", "1:number", "None:number"])
}

@Test func sqlColoursKeywordsInAnyCase() {
    let got = found("-- all\nSelect count(*) from t where a = 'x' AND b > 10", "sql")
    #expect(got == ["-- all:comment", "Select:keyword", "count:type", "from:keyword", "where:keyword", "'x':string", "AND:keyword", "10:number"])
}

@Test func htmlColoursTagsAttributesAndComments() {
    let got = found("<!DOCTYPE html>\n<a href=\"/x\" id=y>&amp;</a><!-- c -->", "xml")
    #expect(got == ["<!DOCTYPE html>:meta", "a:keyword", "href:attr", "\"/x\":string", "id:attr", "y:string", "&amp;:string", "a:keyword", "<!-- c -->:comment"])
}

@Test func yamlColoursKeysValuesAndComments() {
    let got = found("---\nname: \"a b\"  # who\nitems:\n  - 3\n  - on\n  - plain text", "yaml")
    #expect(got == ["---:meta", "name:attr", "\"a b\":string", "# who:comment", "items:attr", "-:meta", "3:number", "-:meta", "on:number", "-:meta"])
}

@Test func aLanguageNotColouredDrawsAsPlainCode() {
    #expect(CodeTokens.attributed("main = pure ()", language: "haskell") == nil)
    #expect(CodeTokens.attributed("print(1)", language: nil) == nil)
    #expect(CodeTokens.tokens("print(1)", language: "haskell").isEmpty)
}

@Test func theColouredTextHoldsTheCodeCharacterForCharacter() {
    let code = "def f():\n    return \"é\" # naïve 🙂\n"
    let shown = CodeTokens.attributed(code, language: "python")
    #expect(shown.map { String($0.characters) } == code)
    #expect(CodeTokens.attributed("", language: "python").map { String($0.characters) } == "")
}

@Test func everyColourTheSnapshotCanCarryIsOneOfTheDesktopsEight() {
    #expect(CodeColor.allCases.count == 8)
    #expect(CodeTokens.languages.count == 16)
}

@Test func aSnapshotNodeReadsItsCodeLanguageAndAnOlderOneHasNone() throws {
    let with = try JSONDecoder().decode(SnapshotNode.self, from: Data(#"{"title":"x","kind":"code","codeLanguage":"python","created":0,"updated":0}"#.utf8))
    let without = try JSONDecoder().decode(SnapshotNode.self, from: Data(#"{"title":"x","kind":"code","created":0,"updated":0}"#.utf8))
    #expect(with.codeLanguage == "python")
    #expect(without.codeLanguage == nil)
}
