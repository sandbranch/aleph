import SwiftUI

/// Calendar and Notebook, side by side, each a button with its icon and name. At the largest
/// text sizes they stack, so a name never wraps.
struct HomeTiles: View {
    let tiles: [(title: LocalizedStringKey, icon: String, route: Route)]
    @Environment(Navigator.self) private var nav
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            ForEach(Array(tiles.enumerated()), id: \.offset) { _, tile in
                Button { nav.path.append(tile.route) } label: {
                    VStack(alignment: .leading, spacing: 10) {
                        Image(systemName: tile.icon).font(.title2).foregroundStyle(Ink.accent)
                            .frame(height: 32, alignment: .leading)
                        Text(tile.title).font(.headline).foregroundStyle(Ink.ink)
                    }
                    .frame(maxWidth: .infinity, minHeight: 84, alignment: .topLeading)
                    .padding(14)
                    .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
    }
}
