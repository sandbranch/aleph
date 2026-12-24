import SwiftUI

/// M1's screen, kept at the foot of the list: the snapshot's numbers, the
/// change notices, and the captures' round trips.
struct DiagnosticsView: View {
    @Environment(Graph.self) private var graph
    @Environment(Navigator.self) private var nav

    var body: some View {
        List {
            if case .failed(let error) = graph.state {
                Section { Text(ReadWords.sentence(error)).foregroundStyle(.red) }
            }
            if let r = graph.reading {
                Section("Snapshot") {
                    let written = Date(timeIntervalSince1970: r.snapshot.writtenAt / 1000)
                    LabeledContent("Written") {
                        Text("\(written, style: .relative) ago")
                    }
                    LabeledContent("At", value: written.formatted(date: .abbreviated, time: .standard))
                    LabeledContent("Size", value: ByteCountFormatter.string(fromByteCount: Int64(r.bytes), countStyle: .file))
                    LabeledContent("Download", value: ms(r.downloadMs))
                    LabeledContent("Read", value: ms(r.readMs))
                    LabeledContent("Decode", value: ms(r.decodeMs))
                    LabeledContent("Nodes", value: "\(r.snapshot.nodes.count)")
                    LabeledContent("Reads", value: "\(graph.reads)")
                    LabeledContent("Days", value: "\(r.snapshot.days.count)")
                    if let mb = graph.footprintMB {
                        LabeledContent("Memory", value: String(format: "%.0f MB", mb))
                    }
                    if let mb = graph.peakMB {
                        LabeledContent("Memory at most", value: String(format: "%.0f MB", mb))
                    }
                }
            }
            Section("Captures") {
                LabeledContent("Waiting for the Mac", value: "\(graph.pending.count)")
                ForEach(graph.filed) { c in
                    VStack(alignment: .leading) {
                        Text(c.content)
                        Text(String(format: "Filed, round trip %.1f s", c.roundTrip))
                            .font(Face.text(.caption)).foregroundStyle(.secondary)
                    }
                }
            }
            Section("Change notices") {
                ForEach(graph.notices) { n in
                    VStack(alignment: .leading) {
                        Text(n.mechanism.rawValue)
                        Text([n.at.formatted(date: .omitted, time: .standard), n.lagMs.map { "\(ms($0)) behind the Mac" }, n.detail.isEmpty ? nil : n.detail]
                            .compactMap { $0 }.joined(separator: " · "))
                            .font(Face.text(.caption)).foregroundStyle(.secondary)
                    }
                }
            }
            Section {
                Button("Choose Folder") { nav.choosingFolder = true }
            }
        }
        .navigationTitle("Diagnostics")
        .navigationBarTitleDisplayMode(.inline)
        .staleLine()
        .refreshable { await graph.refresh(force: true) }
    }

    private func ms(_ v: Double) -> String {
        v >= 1000 ? String(format: "%.1f s", v / 1000) : String(format: "%.0f ms", v)
    }
}
