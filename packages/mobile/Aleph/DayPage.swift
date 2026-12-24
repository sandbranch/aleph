import SwiftUI

/// A day's page with the Mac's four day controls in its bar: Previous day,
/// Today, Next day and Pick a date. It holds its day as state, so stepping
/// changes the day in place and Back still returns to where the user came from.
/// `start` is the day it opens on, or nil for today.
struct DayPage: View {
    var start: String?
    /// The workspace whose last day this page keeps (backlog #1887): the Calendar tile's page,
    /// which opens on that day next time. Today's page and a day opened from a link keep none.
    var keepsIn: String? = nil

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var day: String?
    /// Which way the last step went: a later day comes in from the trailing edge.
    @State private var forward = true
    @State private var picking = false

    private var shown: String { day ?? start ?? dayString(.now) }

    var body: some View {
        let current = shown
        ZStack {
            DayContent(day: current)
                .id(current)
                .transition(transition)
        }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Previous day", systemImage: "chevron.left") { go(to: DayMath.add(-1, to: current)) }
                    .labelStyle(.iconOnly)
                Button("Today") { go(to: dayString(.now)) }
                Button("Next day", systemImage: "chevron.right") { go(to: DayMath.add(1, to: current)) }
                    .labelStyle(.iconOnly)
                Button("Pick a date", systemImage: "calendar") { picking = true }
                    .labelStyle(.iconOnly)
            }
        }
        .sheet(isPresented: $picking) {
            DayPicker(day: current) { picked in
                picking = false
                go(to: picked)
            }
            .presentationDetents([.medium])
        }
        // The next turn of the main loop, once the frame holding the page is committed.
        .onAppear {
            keepDay(current)
            DispatchQueue.main.async { LaunchClock.mark("Today drawn") }
        }
        .onChange(of: current) { keepDay(current) }
    }

    /// A step slides in from the side it comes from; with Reduce Motion, a cross-fade.
    private var transition: AnyTransition {
        if reduceMotion { return .opacity }
        let edge: Edge = forward ? .trailing : .leading
        return .asymmetric(insertion: .move(edge: edge), removal: .move(edge: forward ? .leading : .trailing))
    }

    private func keepDay(_ day: String) {
        if let keepsIn { HomeKept().keep(day: day, in: keepsIn) }
    }

    private func go(to target: String) {
        guard target != shown else { return }
        // The direction lands in a pass of its own first, so the page leaving
        // takes the transition of this step, not the last one's.
        forward = target > shown
        DispatchQueue.main.async {
            withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy) { day = target }
        }
    }
}

/// One day: its node's page, or its title, the Template rows it draws and what the
/// snapshot dates on it when it holds no node for the day (the Mac makes a day when
/// something lands in it). With nothing on it either, an empty line.
private struct DayContent: View {
    let day: String
    @Environment(Graph.self) private var graph

    var body: some View {
        let title = DayMath.title(day)
        if let id = graph.snapshot?.days[day] {
            NodePage(id: id, title: title, tipsLine: day == dayString(.now))
        } else {
            let dated = graph.derived.dated.groups(on: day)
            let drawn = graph.snapshot.flatMap { DrawnTemplate.plan(day: day, in: $0) }
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(title).font(Face.title(.title2)).foregroundStyle(Ink.ink)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.bottom, 16)
                    if day == dayString(.now) { TipsLineView() }
                    if graph.pending(on: day).isEmpty && dated.isEmpty && drawn == nil {
                        Text(DayMath.emptyLine(day)).foregroundStyle(Ink.muted)
                    }
                    if let drawn {
                        DrawnDayRows(plan: drawn)
                    }
                    PendingRows(day: day)
                    // The Mac opens a day by making it, so its References list what is dated on it.
                    RelationSections(groups: RelationSections.dated(dated))
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .outlineType()
            }
            .titleOnceScrolled(title)
        }
    }
}

/// The Template rows a day the snapshot holds no node for draws (`DrawnTemplate`, backlog #1586): its
/// outline, every row of it drawn, each opening in place on the rows under it.
private struct DrawnDayRows: View {
    let plan: DrawnTemplate.Plan

    @Environment(Graph.self) private var graph
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var open: Set<String> = []

    var body: some View {
        if let s = graph.snapshot {
            let drawing = Outline.Drawing(page: plan, dayOf: graph.derived.dayOf)
            ForEach(Outline.rows(of: plan.day, in: s, open: open, drawing: drawing)) { row in
                if let node = s.nodes[row.node].map(DrawnTemplate.asCopy) {
                    RowView(row: row, node: node, isOpen: open.contains(row.id)) { toggle(row.id) }
                        .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
                }
            }
            .onAppear { openAllForScreenshots(in: s, drawing: drawing) }
        }
    }

    private func toggle(_ key: String) {
        withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy) {
            if open.contains(key) { open.remove(key) } else { open.insert(key) }
        }
    }

    /// `-AlephOpenAll YES` opens every row three levels down, as on a node's page.
    private func openAllForScreenshots(in s: GraphSnapshot, drawing: Outline.Drawing) {
        #if DEBUG
        guard UserDefaults.standard.bool(forKey: "AlephOpenAll"), open.isEmpty else { return }
        for _ in 0..<3 { open.formUnion(Outline.rows(of: plan.day, in: s, open: open, drawing: drawing).map(\.id)) }
        #endif
    }
}

/// The graphical picker: it opens on the day shown, and picking a date goes there.
private struct DayPicker: View {
    let day: String
    let picked: (String) -> Void
    @State private var date: Date

    init(day: String, picked: @escaping (String) -> Void) {
        self.day = day
        self.picked = picked
        _date = State(initialValue: DayMath.date(of: day) ?? .now)
    }

    var body: some View {
        DatePicker("Pick a date", selection: $date, displayedComponents: .date)
            .datePickerStyle(.graphical)
            .labelsHidden()
            .padding(.horizontal, 12)
            .padding(.top, 12)
            .frame(maxHeight: .infinity, alignment: .top)
            .onChange(of: date) { picked(dayString(date)) }
    }
}

/// Day arithmetic on `2026-10-20` strings, in the Gregorian calendar and the
/// phone's time zone, counting days from noon so a daylight-saving change
/// never skips or repeats one.
nonisolated enum DayMath {
    static func calendar(_ zone: TimeZone = .current) -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c
    }

    /// The day's noon, or nil for a string that is no date.
    static func date(of day: String, in zone: TimeZone = .current) -> Date? {
        let p = day.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return calendar(zone).date(from: DateComponents(year: p[0], month: p[1], day: p[2], hour: 12))
    }

    static func add(_ days: Int, to day: String, in zone: TimeZone = .current) -> String {
        guard let d = date(of: day, in: zone), let next = calendar(zone).date(byAdding: .day, value: days, to: d) else { return day }
        return dayString(next, in: zone)
    }

}

@MainActor extension DayMath {
    /// A day's title: the year shows only for a day of another year, as the Mac's.
    static func title(_ day: String) -> String {
        dayTitle(day) ?? day
    }

    static func emptyLine(_ day: String) -> String {
        let today = dayString(.now)
        if day == today { return "Nothing yet today." }
        return day < today ? "Nothing on this day." : "Nothing yet for this day."
    }
}
