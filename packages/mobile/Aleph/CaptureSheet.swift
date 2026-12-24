import SwiftUI

/// A capture's text as typed: the `#words` in it become its tags, as typing
/// `#tag` on the desktop makes one, and the rest is the row's text.
nonisolated struct TypedCapture: Equatable {
    let content: String
    /// In Org form, as the desktop keeps them (`canonicalTagName`), in the order typed.
    let tags: [String]

    init(_ typed: String) {
        var words: [Substring] = []
        var tags: [String] = []
        for word in typed.split(separator: " ", omittingEmptySubsequences: false) {
            if word.count > 1, word.first == "#" {
                let name = Self.canonical(String(word.dropFirst()))
                if !name.isEmpty {
                    if !tags.contains(name) { tags.append(name) }
                    continue
                }
            }
            words.append(word)
        }
        content = words.joined(separator: " ").trimmingCharacters(in: .whitespaces)
        self.tags = tags
    }

    /// The desktop's `canonicalTagName`: lowercase, anything but a letter, a
    /// digit or `_@#%` made `_`, runs of `_` made one, none at the ends.
    static func canonical(_ raw: String) -> String {
        var out = ""
        for ch in raw.trimmingCharacters(in: .whitespaces).lowercased() {
            let keep = ch.isLetter || ch.isNumber || "_@#%".contains(ch)
            let next: Character = keep ? ch : "_"
            if next == "_", out.last == "_" { continue }
            out.append(next)
        }
        return out.trimmingCharacters(in: CharacterSet(charactersIn: "_"))
    }
}

/// The capture sheet: one row, with its tags typed as `#words`, a note and a
/// task's box. Add writes it to `captures/` for the Mac to file under today.
struct CaptureSheet: View {
    @Environment(Graph.self) private var graph
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var note = ""
    @State private var task = false
    @State private var failure: String?
    @FocusState private var focus: Field?
    /// The box's frame, which grows with the text; its tap area is 44 by 44 pt at least.

    private enum Field { case text, note }

    private var typed: TypedCapture { TypedCapture(text) }
    private var isBlank: Bool { typed.content.isEmpty && typed.tags.isEmpty && note.trimmingCharacters(in: .whitespaces).isEmpty && !task }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(alignment: .top, spacing: 8) {
                        Button {
                            task.toggle()
                        } label: {
                            Group {
                                if task { TaskBox(done: false) } else { Bullet(glyph: .dot) }
                            }
                            .frame(minWidth: 20, minHeight: 22)
                            .contentShape(TapArea())
                        }
                        .buttonStyle(.plain)
                        // A switch for VoiceOver, its state on or off (backlog #1805). Its name is
                        // no text laid out, so the audit finds no text clipped in the box's 20 pt.
                        .accessibilityRepresentation {
                            Toggle(isOn: $task) { EmptyView() }
                                .accessibilityLabel("Task")
                        }
                        TextField("Capture", text: $text, axis: .vertical)
                            .focused($focus, equals: .text)
                            .onChange(of: text) {
                                // One row: Return adds it.
                                if text.contains("\n") {
                                    text = text.replacingOccurrences(of: "\n", with: "")
                                    add()
                                }
                            }
                    }
                    if !typed.tags.isEmpty {
                        RowText.chipText(RowText.tagChips(typed.tags, tags: graph.snapshot?.tags ?? [:]))
                            .textRenderer(TagChipGrounds())
                            .accessibilityLabel(Spoken.tags(typed.tags) ?? "")
                    }
                    TextField("Note", text: $note)
                        .focused($focus, equals: .note)
                        .font(Face.text(.subheadline))
                        .foregroundStyle(Ink.muted)
                        .onSubmit(add)
                } footer: {
                    if let failure {
                        Text(failure).foregroundStyle(.red)
                    } else {
                        Text("Lands under today on the Mac. #words become tags.")
                    }
                }
            }
            .navigationTitle("Capture")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", role: .cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add", action: add).disabled(isBlank)
                }
            }
        }
        .onAppear { focus = .text }
    }

    private func add() {
        guard !isBlank else { return }
        let capture = PhoneCapture.make(
            content: typed.content,
            note: note.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\n", with: " "),
            tags: typed.tags,
            task: task ? "todo" : nil
        )
        Task {
            if let error = await graph.capture(capture) {
                failure = "Not saved: \(error)"
            } else {
                dismiss()
            }
        }
    }
}
