import SwiftUI

/// The path above a page, as the Mac's breadcrumb trail draws it: the nodes above it from the
/// top, each crumb opening its node, on one line. A path too long keeps its first crumb, a `…`
/// listing the folded ones, and as many of the last as fit (`crumbsToFold`), so it says where it
/// starts and where the page sits. A page with no path (a top-level one, the Library alone) draws none.
struct PagePath: View {
    let id: String
    /// The parent a relation's row is listed at: its path is then that place's (backlog #1801).
    var place: String? = nil

    @Environment(Graph.self) private var graph
    @Environment(Navigator.self) private var nav

    var body: some View {
        if let crumbs = graph.search.crumbItems(of: id, trail: true, through: place), !crumbs.isEmpty {
            // The widest line that fits, then fewer of the last crumbs, then one with the first and the last.
            ViewThatFits(in: .horizontal) {
                ForEach(PagePath.folds(of: crumbs.count), id: \.self) { kept in
                    line(crumbs, kept: kept)
                }
                line(crumbs, kept: 1, clipped: true)
            }
            .font(Face.text(.footnote))
            .foregroundStyle(Ink.muted)
            .accessibilityElement(children: .contain)
        }
    }

    /// How many of the last crumbs each candidate keeps after the first, the widest first: all,
    /// then one fewer, down to two (the Mac keeps the first and the last, and folds between).
    static func folds(of count: Int) -> [Int] {
        count <= 2 ? [max(0, count - 1)] : Array(stride(from: count - 1, through: 2, by: -1))
    }

    /// The first crumb, the folded ones, and the last `kept`.
    static func split(_ crumbs: [SearchIndex.Crumb], kept: Int) -> (first: SearchIndex.Crumb, folded: [SearchIndex.Crumb], last: [SearchIndex.Crumb]) {
        let last = Array(crumbs.dropFirst().suffix(kept))
        let folded = Array(crumbs.dropFirst().dropLast(last.count))
        return (crumbs[0], folded, last)
    }

    private func line(_ crumbs: [SearchIndex.Crumb], kept: Int, clipped: Bool = false) -> some View {
        let parts = Self.split(crumbs, kept: kept)
        return HStack(spacing: 4) {
            crumb(parts.first)
            if !parts.folded.isEmpty {
                separator
                Menu {
                    ForEach(parts.folded, id: \.id) { c in
                        Button(c.shown) { if let id = c.id { nav.open(id) } }
                    }
                } label: {
                    Text("…").padding(.horizontal, 2)
                }
                .accessibilityLabel("\(parts.folded.count) more")
            }
            ForEach(Array(parts.last.enumerated()), id: \.offset) { _, c in
                separator
                crumb(c)
            }
        }
        .lineLimit(1)
        .fixedSize(horizontal: !clipped, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var separator: some View {
        Image(systemName: "chevron.right").font(.system(size: 8, weight: .semibold)).accessibilityHidden(true)
    }

    @ViewBuilder private func crumb(_ c: SearchIndex.Crumb) -> some View {
        if let id = c.id {
            Button { nav.open(id) } label: { Text(c.shown).lineLimit(1) }
                .buttonStyle(.plain)
        } else {
            Text(c.shown).lineLimit(1)
        }
    }
}
