import SwiftUI

/// Search over a page (backlog #1889): while the bottom bar's field is in use,
/// as the system has it, the results cover the page, fading in and out.
struct SearchCover: View {
    /// The design system's `base` and `quick` (docs/design-system.md, Motion).
    static let base = 0.18, quick = 0.12

    /// The words in the page's field.
    @Binding var query: String

    @Environment(\.isSearching) private var isSearching
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if isSearching {
                SearchResults(query: $query)
                    .transition(.opacity)
            }
        }
        // Motion rule 4: the results arrive over `base` and leave over `quick`; Reduce Motion takes `quick` both
        // ways, a fade alone either way.
        .animation(.easeOut(duration: isSearching && !reduceMotion ? Self.base : Self.quick), value: isSearching)
    }

    /// While search's words are built after the workspace opens (backlog #1812): how far it has come, and what
    /// was typed meanwhile, whose results appear by themselves once it's done.
    static func gettingReady(_ progress: (done: Int, of: Int)?, typed: String) -> String {
        guard let progress else { return "Search is getting ready…" }
        let count = "Search is getting ready: \(progress.done.formatted()) of \(progress.of.formatted()) nodes."
        return typed.isEmpty ? count : count + " The nodes holding “\(typed)” appear once it’s done."
    }
}

/// Search's results (docs/plans/m5-phone-search.md): the nodes whose text,
/// other names or note hold the words typed, in Cmd+F's order, each drawn as
/// its row with what it found marked, its tags and path under it. They cover
/// the page Search was opened on, which stays under them; a tap opens a
/// result's page over both, and Back returns here with the words and the
/// scroll kept. With nothing typed, the recent searches stand in their place.
private struct SearchResults: View {
    @Binding var query: String

    @Environment(Graph.self) private var graph
    @Environment(Navigator.self) private var nav

    /// The results' column, which sets how much a result's four lines hold.
    @State private var width: CGFloat = 0

    var body: some View {
        let typed = query.trimmingCharacters(in: .whitespaces)
        Group {
            if graph.search.isReady, typed.isEmpty, !nav.recent.list.isEmpty {
                RecentList(query: $query)
            } else {
                found(typed)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .scrollDismissesKeyboard(.immediately)
        // The page's own ground, so the page under it is hidden whole.
        .background(Color(uiColor: .systemBackground), ignoresSafeAreaEdges: .all)
        #if DEBUG
        .task(id: query) {
            let clock = ContinuousClock()
            var result = SearchFound(results: [], total: 0)
            let took = clock.measure { result = graph.search.search(query) }
            let ms = Double(took.components.seconds) * 1000 + Double(took.components.attoseconds) / 1e15
            log(String(format: "search \"%@\": %d of %d, %.2f ms", query, result.results.count, result.total, ms))
        }
        #endif
    }

    /// The results of the words typed, or the line that stands for them.
    private func found(_ typed: String) -> some View {
        let found = graph.search.search(query)
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if !graph.search.isReady {
                    line(SearchCover.gettingReady(graph.searchProgress, typed: typed))
                } else if typed.isEmpty {
                    line("Nodes whose text, other names or note hold the words you type appear here.")
                } else if found.results.isEmpty {
                    line("No node holds “\(typed)”. Try fewer words, or the start of a word.")
                } else {
                    ForEach(found.results, id: \.id) { r in
                        if let node = graph.snapshot?.nodes[r.id] {
                            RowView(
                                row: VisibleRow(id: "search:\(r.id)", node: r.id, depth: 0, clone: false, cycle: false),
                                node: node, isOpen: false,
                                search: RowSearch(query: query, near: r.near, crumbs: graph.search.shownCrumbs(of: r.id), width: max(0, width - 40))
                            ) {}
                        }
                    }
                    if found.total > found.results.count {
                        Text("\(found.results.count.formatted()) of \(found.total.formatted()) nodes. Add a word to narrow the list.")
                            .font(Face.text(.footnote))
                            .foregroundStyle(Ink.muted)
                            .padding(.top, 16)
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 40)
            .outlineType()
        }
    }

    private func line(_ text: String) -> some View {
        Text(text)
            .font(Face.text(.body))
            .foregroundStyle(Ink.muted)
    }
}

/// With nothing typed, the searches whose results were opened, newest first
/// (backlog #1890): a tap runs one again, a swipe takes one away, and Clear at
/// the list's head takes them all.
private struct RecentList: View {
    @Binding var query: String

    @Environment(Navigator.self) private var nav

    var body: some View {
        List {
            HStack(alignment: .firstTextBaseline) {
                Text("Recent searches")
                    .font(Face.text(.caption, weight: .semibold))
                    .textCase(.uppercase)
                    .tracking(0.5)
                    .foregroundStyle(Ink.muted)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                // Borderless, so a tap on the heading beside it clears nothing.
                Button("Clear") { nav.recent.clear() }
                    .buttonStyle(.borderless)
                    .font(Face.text(.subheadline))
                    .foregroundStyle(Ink.accent)
                    .contentShape(TapArea())
                    .accessibilityLabel("Clear recent searches")
            }
            .listRowInsets(EdgeInsets(top: 8, leading: 20, bottom: 4, trailing: 20))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            ForEach(nav.recent.list, id: \.self) { words in
                Button { query = words } label: {
                    // The clock stands on the first line, and a search that wraps keeps its column at every size.
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Image(systemName: "clock.arrow.circlepath")
                            .foregroundStyle(Ink.faint)
                            .accessibilityHidden(true)
                        Text(words).foregroundStyle(Ink.ink)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .font(Face.text(.body))
                .lineLimit(2)
                .accessibilityHint("Searches for these words again.")
                .swipeActions {
                    Button("Remove", role: .destructive) { nav.recent.forget(words) }
                }
                .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
    }
}
