import SwiftUI

/// The Properties the Mac keeps under its anchor: each field's definition, by its name. The
/// snapshot's `fields` names each by its definition's node, and a name no node backs (a key
/// the formats hold only for a field's use) has no page, so it is left out.
enum PropertyList {
    static func entries(in s: GraphSnapshot) -> [(id: String, name: String)] {
        s.fields.compactMap { id, field in s.nodes[id] == nil ? nil : (id, field.name) }
            .sorted {
                let order = $0.1.localizedCaseInsensitiveCompare($1.1)
                return order == .orderedSame ? $0.0 < $1.0 : order == .orderedAscending
            }
    }
}

/// The page Properties opens: one row for each, opening the definition's page.
struct PropertiesPage: View {
    @Environment(Graph.self) private var graph

    var body: some View {
        if let s = graph.snapshot {
            let entries = PropertyList.entries(in: s)
            List {
                if entries.isEmpty {
                    Text("No properties yet").foregroundStyle(Ink.muted)
                }
                ForEach(entries, id: \.id) { entry in
                    NavigationLink(value: Route.node(entry.id)) { Text(entry.name).lineLimit(1) }
                }
            }
            .navigationTitle("Properties")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}
