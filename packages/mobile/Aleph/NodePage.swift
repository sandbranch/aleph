import SwiftUI

/// A node's page: its title with its tags, its note and fields, its rows as
/// the outline (a search node's results, a formula's list under the rows typed
/// there), and the nodes that link to it.
struct NodePage: View {
    let id: String
    /// The title a day's page takes, in place of the node's.
    var title: String?
    /// Whether the phone's own line about the tips stands under the title (backlog #1824): Today's page.
    var tipsLine = false

    @Environment(Graph.self) private var graph
    @Environment(Navigator.self) private var nav
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var open: Set<String> = []
    /// Whether the Calendar's page has opened this year and month, so a row closed after stays closed.
    @State private var calendarOpened = false
    /// The looks in progress: this page's search, and each search open as a row (backlog #1681).
    @State private var looks = Looks()
    /// The picture shown full screen, from a tap on its figure (backlog #1771).
    @State private var pictureShow = PictureShow()
    /// The width the page's rows have, the screen's less the margins: how many cards a line of a Cards list holds.
    /// 0 until measured, which holds one, as a phone's screen does upright.
    @State private var width: CGFloat = 0
    /// The page's Unlinked mentions, worked out off the main thread for the snapshot they were read from (backlog
    /// #1801): they land after the other groups, last on the page, so nothing above them moves.
    @State private var unlinked: (read: UnlinkedRead, entries: [RelationIndex.Entry])?

    /// What a page's Unlinked mentions were read for: the page, and the snapshot's write.
    private struct UnlinkedRead: Equatable {
        let id: String
        let writtenAt: Double?
    }

    /// `-AlephScrollEnd YES` opens a page at its foot, where its relations are, to check them by screenshot.
    private static var startsAtFootForScreenshots: Bool {
        #if DEBUG
        UserDefaults.standard.bool(forKey: "AlephScrollEnd")
        #else
        false
        #endif
    }

    /// The room on each side of the page.
    private static let margin: CGFloat = 20

    var body: some View {
        if let s = graph.snapshot, let node = s.nodes[id] {
            page(node, in: s)
        } else if graph.snapshot != nil {
            ContentUnavailableView("Not in the graph any more", systemImage: "questionmark.circle", description: Text("It was trashed on the Mac, or moved out of reach."))
                // A node missing from a stale workspace: the line says how old it is.
                .staleLine()
        }
    }

    private func page(_ node: SnapshotNode, in s: GraphSnapshot) -> some View {
        let drawing = drawing(in: s)
        let readRows = node.layout == "document" ? Outline.document(of: id, in: s, drawn: drawing?.page) : []
        let (walked, heads) = headed(in: s, document: readRows, drawing: drawing)
        // The numbers of a numbered list (backlog #145), worked out once its groups' headings are known.
        let document = Outline.numbered(readRows, page: id, in: s, heads: heads)
        let rows = node.layout == "document" ? walked : Outline.numbered(walked, page: id, in: s, heads: heads)
        let active = Looks.active(page: id, in: s, rows: rows, open: open)
        let fresh = looks.fresh(active)
        // The page is reached through the parent its path shows, which its "Cloned in" leaves out.
        let cameThrough = graph.search.crumbItems(of: id, trail: true)?.last { $0.id != nil }?.id
        let read = UnlinkedRead(id: id, writtenAt: s.writtenAt)
        var relations = graph.derived.relations.groups(of: id, cameThrough: cameThrough)
        if let unlinked, unlinked.read == read, !unlinked.entries.isEmpty {
            relations.append(RelationIndex.Group(title: RelationIndex.unlinkedTitle, kind: .unlinked, entries: unlinked.entries))
        }
        let pagePictures = { () -> [String] in (title == nil ? Picture.paths(of: node) : [])
            + (node.layout == "document" ? document.flatMap { pictures(of: $0.node, in: s) } : rows.flatMap { pictures(of: $0, in: s) })
            + relations.flatMap(\.entries).flatMap { pictures(of: $0.node, in: s) } }
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if title == nil, let cover = node.cover {
                    CoverBand(id: id, path: cover)
                        .padding(.horizontal, -Self.margin)
                        .padding(.bottom, 12)
                }
                header(node, in: s)
                    .padding(.bottom, 16)
                if tipsLine { TipsLineView() }
                if node.layout == "document" {
                    ForEach(document) { row in
                        if let child = s.nodes[row.node].map({ row.drawn ? DrawnTemplate.asCopy($0) : $0 }) {
                            if let head = heads[row.id] { GroupHeadView(heading: head, inDocument: true) }
                            DocumentRowView(row: row, node: child)
                        }
                    }
                } else {
                    ForEach(rows) { row in
                        if let values = row.values {
                            // The plain values of a formula's list, under the rows typed there (FX6).
                            FormulaItemsView(row: row, values: values)
                                .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
                        } else if let cards = row.cards, let list = s.nodes[row.node] {
                            // A line of a Cards list's cards (backlog #1773), a group's heading over its first line.
                            VStack(alignment: .leading, spacing: 0) {
                                if let head = cards.first.flatMap({ heads[$0.id] }) {
                                    GroupHeadView(heading: head)
                                        .padding(.leading, CGFloat(row.depth) * RowView.indent)
                                }
                                CardLineView(line: row, list: list, fresh: fresh[row.parent] ?? [])
                            }
                            .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
                        } else if let child = s.nodes[row.node].map({ row.drawn ? DrawnTemplate.asCopy($0) : $0 }) {
                            RowView(row: row, node: child, isOpen: open.contains(row.id), fresh: fresh[row.parent]?.contains(row.node) == true, head: heads[row.id]) { toggle(row.id) }
                                .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
                        }
                    }
                }
                if let day = graph.derived.dayOf[id] {
                    PendingRows(day: day)
                }
                // The page's relations in the Mac's order (backlog #1801), under Relations and References.
                RelationSections(groups: relations)
            }
            .padding(.horizontal, Self.margin)
            .padding(.bottom, 40)
            .outlineType()
            .environment(\.propertiesPage, id)
        }
        .defaultScrollAnchor(Self.startsAtFootForScreenshots ? .bottom : .top)
        #if ALEPH_PROBE
        .background { PageOpenMarker() }
        #endif
        // The scroll view's width comes from the screen, never from its rows, so measuring it lays nothing out again.
        .onGeometryChange(for: CGFloat.self) { $0.size.width - 2 * Self.margin } action: { width = $0 }
        .picturesFullScreen(pictureShow) { pictureURLs(pagePictures()) }
        .titleOnceScrolled(title ?? RowText.titled(graph.derived.calendar[id]?.name ?? node.title, icon: node.icon))
        .onAppear {
            #if ALEPH_PROBE
            PageOpenProbe.appeared()
            #endif
            openCalendar(in: s, drawing: drawing)
            openAllForScreenshots(in: s, drawing: drawing)
            showPictureForScreenshots { pictureURLs(pagePictures()) }
            // A look begins as the page shows, or a search's row opens: the last one's results are read, then these are kept.
            looks.sync(active)
        }
        .task(id: read) {
            let search = graph.search, index = graph.derived.relations
            let entries = await search.unlinkedLater(of: read.id, in: index)
            if !Task.isCancelled { unlinked = (read, entries) }
        }
        .onDisappear { looks.sync([:]) }
        .onChange(of: active) { _, now in looks.sync(now) }
    }

    private func header(_ node: SnapshotNode, in s: GraphSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            PagePath(id: id)
            // The page's title is its heading for VoiceOver, its tags said as words (backlog #1805).
            if let title {
                Text(title).font(Face.title(.title2)).foregroundStyle(Ink.ink)
                    .accessibilityAddTraits(.isHeader)
            } else {
                RowContent(id: id, node: node, face: RowFace(family: .title, style: .title2))
                    .accessibilityAddTraits(.isHeader)
                // A picture's own page shows it under its name, as the Mac's file page does.
                RowPictures(node: node)
            }
            // What a search node looks for, as the Mac's page shows its conditions (backlog #1826).
            if let line = PageLines.searchLine(of: node) {
                Text(line).font(Face.text(.footnote)).foregroundStyle(Ink.muted)
            }
            // The node's other names, as the Mac's "Also" line under its title.
            let names = PageLines.otherNames(of: node)
            if !names.isEmpty {
                PageLines.also(names).font(Face.text(.footnote))
            }
            if let note = node.note, !note.isEmpty {
                RowFace(family: .text, style: .subheadline).note(AttributedString(note), at: typeSize).foregroundStyle(Ink.muted)
            }
            // Where it was made, the place alone, opening its page.
            if let place = PageLines.madeIn(node, in: s) {
                HStack(spacing: 4) {
                    Text("Made in").foregroundStyle(Ink.muted)
                    NavigationLink(value: Route.node(place.id)) {
                        Text(place.name).foregroundStyle(Ink.muted).underline(color: Ink.ruleStrong)
                    }
                    .buttonStyle(.plain)
                }
                .font(Face.text(.footnote))
            }
            let lines = FieldTable.lines(of: node, in: s)
            if !lines.isEmpty {
                FieldsView(node: node, lines: lines, place: PropertiesFold.page(id), onPage: true).padding(.top, 4)
            }
            // Its list's view chip, between its fields and its rows, as the Mac's (backlog #1778, #1803).
            if let chip = ListInView.chip(of: id, in: s) {
                ViewChipLine(chip: chip).padding(.top, 4)
            }
        }
        .padding(.top, 8)
    }

    /// The page's rows and the heading before each row that starts a group (backlog #1792, #1803), by the row's id,
    /// a card's in a Cards list. A grouped Cards list's lines break where a group starts, so its heading stands over
    /// a line of its own: the rows are laid out again when a heading falls inside a line.
    private func headed(in s: GraphSnapshot, document: [DocumentRow], drawing: Outline.Drawing?) -> (rows: [VisibleRow], heads: [String: GroupHeads.Heading]) {
        let own = graph.derived.ownValues
        if !document.isEmpty {
            // A drawn row starts no group: the Mac heads a group at its first row of the list's own.
            let entries = document.filter { !$0.drawn }.map { GroupHeads.Entry(id: $0.id, node: $0.node, parent: $0.parent, list: $0.list) }
            return (Outline.rows(of: id, in: s, open: open, width: width, drawing: drawing), GroupHeads.headings(of: entries, in: s, own: own))
        }
        let rows = Outline.rows(of: id, in: s, open: open, width: width, drawing: drawing)
        let heads = GroupHeads.headings(of: GroupHeads.entries(of: rows), in: s, own: own)
        let inside = rows.contains { $0.cards?.dropFirst().contains { heads[$0.id] != nil } == true }
        return inside ? (Outline.rows(of: id, in: s, open: open, width: width, breaks: Set(heads.keys), drawing: drawing), heads) : (rows, heads)
    }

    /// The Template rows the page draws (`DrawnTemplate`, backlog #1586): those of the day it is or stands in, and
    /// of each day it lists. None while no Calendar level gives a tag.
    private func drawing(in s: GraphSnapshot) -> Outline.Drawing? {
        guard s.calendarTags?.day != nil else { return nil }
        let dayOf = graph.derived.dayOf
        let day = dayOf[id] ?? graph.search.crumbItems(of: id)?.lazy.compactMap { $0.id.flatMap { dayOf[$0] } }.first
        return Outline.Drawing(page: day.flatMap { DrawnTemplate.plan(day: $0, in: s) }, dayOf: dayOf)
    }

    /// The Calendar's page opens on this year and this month, once a visit, so their days show (backlog #1825).
    private func openCalendar(in s: GraphSnapshot, drawing: Outline.Drawing?) {
        guard !calendarOpened else { return }
        calendarOpened = true
        let opening = CalendarNames.opening(of: id, in: s, entries: graph.derived.calendar) {
            Outline.rows(of: id, in: s, open: $0, width: width, drawing: drawing)
        }
        open.formUnion(opening)
    }

    /// `-AlephOpenAll YES` opens every row three levels down, to check a page by screenshot.
    private func openAllForScreenshots(in s: GraphSnapshot, drawing: Outline.Drawing?) {
        #if DEBUG
        guard UserDefaults.standard.bool(forKey: "AlephOpenAll"), open.isEmpty else { return }
        for _ in 0..<3 { open.formUnion(Outline.rows(of: id, in: s, open: open, width: width, drawing: drawing).map(\.id)) }
        #endif
    }

    /// The pictures the page shows, in its order, each once: what the full-screen viewer swipes through.
    private func pictureURLs(_ paths: [String]) -> [URL] {
        guard let folder = graph.workspace else { return [] }
        var seen = Set<String>()
        return paths.filter { seen.insert($0).inserted }.compactMap { Cover.fileURL($0, in: folder) }
    }

    /// The pictures a node's text holds.
    private func pictures(of node: String, in s: GraphSnapshot) -> [String] {
        s.nodes[node].map(Picture.paths) ?? []
    }

    /// The pictures a row of the outline shows: those its text holds; on a line of cards, each card's picture
    /// across its top, then those its text holds (backlog #1773).
    private func pictures(of row: VisibleRow, in s: GraphSnapshot) -> [String] {
        if row.values != nil { return [] }
        guard let cards = row.cards else { return pictures(of: row.node, in: s) }
        let band = s.nodes[row.node]?.cards?.pictures ?? [:]
        return cards.flatMap { [band[$0.node]].compactMap { $0 } + pictures(of: $0.node, in: s) }
    }

    /// `-AlephShowPicture <n>` shows the page's picture `n`, from 1, full screen, to check the viewer by screenshot.
    private func showPictureForScreenshots(_ pictures: () -> [URL]) {
        #if DEBUG
        let n = UserDefaults.standard.integer(forKey: "AlephShowPicture")
        let urls = n > 0 ? pictures() : []
        guard n > 0, urls.indices.contains(n - 1), pictureShow.url == nil else { return }
        Task {
            try? await Task.sleep(for: .seconds(1))
            pictureShow.url = urls[n - 1]
        }
        #endif
    }

    private func toggle(_ key: String) {
        withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy) {
            if open.contains(key) { open.remove(key) } else { open.insert(key) }
        }
    }
}

/// The lines under a page's title that the Mac draws there: the node's other
/// names after "Also", and "Made in" its place.
nonisolated enum PageLines {
    /// The node's other names, none of them empty, in the order it keeps them.
    static func otherNames(of node: SnapshotNode) -> [String] {
        (node.aliases ?? []).filter { !$0.isEmpty }
    }

    /// The line's words as plain text: `Also  Anna  ·  A.`.
    static func alsoWords(_ names: [String]) -> String {
        "Also" + names.enumerated().map { ($0 == 0 ? "  " : "  ·  ") + $1 }.joined()
    }

    /// What a search node looks for, in the Mac's words; nil on any other node, or from a Mac that writes none.
    static func searchLine(of node: SnapshotNode) -> String? {
        guard node.kind == "search", let line = node.searchLine, !line.isEmpty else { return nil }
        return line
    }

    /// "Also", then each name with a middle dot between, the word faint and the names muted.
    static func also(_ names: [String]) -> Text {
        var line = Text("Also").foregroundStyle(Ink.muted)
        for (i, name) in names.enumerated() {
            line = line + Text(i == 0 ? "  " : "  ·  ").foregroundStyle(Ink.faint) + Text(name).foregroundStyle(Ink.muted)
        }
        return line
    }

    /// The place a node was made in, when the snapshot holds it.
    static func madeIn(_ node: SnapshotNode, in s: GraphSnapshot) -> (id: String, name: String)? {
        guard let id = node.madeAt, let place = s.nodes[id] else { return nil }
        return (id, place.title)
    }
}

/// A day's page title as the Mac names it (`CalendarNames`): `Tuesday, 21 October`, with the year for another year's day.
nonisolated func dayTitle(_ day: String) -> String? {
    let parts = day.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return nil }
    return CalendarNames.day(parts[0], parts[1], parts[2])
}

/// The page's title in the bar once the page has scrolled its own title away:
/// the page shows it first, in full, with its tags. VoiceOver hears the title in
/// the bar at once, as a heading: before the page scrolls, the bar holds it in
/// clear ink, where the title will show (backlog #1805). A day's page has no
/// room for it beside its four day controls, scrolled or not, so there VoiceOver
/// meets the day's name as the page's own heading.
private struct TitleOnceScrolled: ViewModifier {
    let title: String
    @State private var scrolled = false

    /// `-AlephScrolled YES` shows the bar's title at rest, to check it by screenshot.
    private static var showsTitleForScreenshots: Bool {
        #if DEBUG
        UserDefaults.standard.bool(forKey: "AlephScrolled")
        #else
        false
        #endif
    }

    func body(content: Content) -> some View {
        let shows = scrolled || Self.showsTitleForScreenshots
        content
            .onScrollGeometryChange(for: Bool.self) { geo in
                geo.contentOffset.y + geo.contentInsets.top > 44
            } action: { _, now in
                scrolled = now
            }
            .navigationTitle(shows ? title : "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !shows {
                    ToolbarItem(placement: .principal) {
                        Text(title)
                            .font(Face.text(.headline, weight: .semibold))
                            .lineLimit(1)
                            .foregroundStyle(.clear)
                            .accessibilityAddTraits(.isHeader)
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            }
    }
}

/// A page's type, a Dynamic Type step above the system's: body 19 pt at the
/// default size, the notes, chips and fields with it. The accessibility sizes
/// stay as they are.
private struct OutlineType: ViewModifier {
    @Environment(\.dynamicTypeSize) private var size

    func body(content: Content) -> some View {
        let sizes = DynamicTypeSize.allCases
        let next = size.isAccessibilitySize ? size : sizes.firstIndex(of: size).map { sizes[$0 + 1] } ?? size
        content.dynamicTypeSize(next)
    }
}

extension View {
    func titleOnceScrolled(_ title: String) -> some View {
        modifier(TitleOnceScrolled(title: title))
    }

    func outlineType() -> some View {
        modifier(OutlineType())
    }
}
