import SwiftUI
import WebKit

// A kept page under its row (docs/plans/keep-page.md, backlog #1771): the
// local copy the Mac's Keep page saved into `assets/`, as one HTML file. The Mac
// names the copy by the page's title and opens it in the browser. The phone
// draws it as a card in the look of the Mac's link card, its title and the site
// it was kept from, and a tap opens the copy full screen, read from the
// workspace's file. Nothing in it is fetched from the web.

/// A kept page's card: its title, as the row's text labels the copy, and the
/// site it was kept from. A copy that isn't there to open says why in one line.
struct KeptPageCard: View {
    let path: String
    let title: String

    @Environment(Graph.self) private var graph
    @Environment(PictureShow.self) private var show: PictureShow?
    @State private var found: PictureLoader.Found?

    var body: some View {
        if let url = graph.workspace.flatMap({ Cover.fileURL(path, in: $0) }) {
            content(url)
                .task(id: graph.readAt) { await find(url) }
        }
    }

    @ViewBuilder
    private func content(_ url: URL) -> some View {
        if let words = PictureWords.line(for: found, kind: .page) {
            FigureNote(words: words)
        } else {
            // The card shows while the copy is read: its title is the row's, and the site joins its line once read.
            let address = FigureLoader.shared.address(of: url)
            let site = address.flatMap(RowText.site)
            Button {
                show?.page = KeptPageShow(url: url, title: title)
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(Face.text(.subheadline, weight: .semibold))
                        .foregroundStyle(Ink.ink)
                        .lineLimit(2)
                    HStack(spacing: 4) {
                        if let site, let icon = graph.siteIcons[site] {
                            Image(uiImage: icon).accessibilityHidden(true)
                        }
                        Text(KeptPage.line(site: site))
                            .font(Face.text(.footnote))
                            .foregroundStyle(Ink.muted)
                            .lineLimit(1)
                    }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .contentShape(RoundedRectangle(cornerRadius: LinkCardView.corner, style: .continuous))
            }
            .buttonStyle(CardPress())
            .accessibilityElement(children: .combine)
            .accessibilityLabel(Spoken.keptPage(title: title, site: site))
            .accessibilityHint("Shows the copy kept in your workspace")
        }
    }

    /// Whether the copy is there, and the site it was kept from; while iCloud downloads it, asked again each second the row is in view.
    private func find(_ url: URL) async {
        var now = await FigureLoader.shared.findPage(url)
        while now == .downloading {
            found = now
            try? await Task.sleep(for: .seconds(1))
            if Task.isCancelled { return }
            now = await FigureLoader.shared.findPage(url)
        }
        found = now
        if now.size != nil, FigureScreenshots.opens(path) {
            try? await Task.sleep(for: .seconds(1))
            show?.page = KeptPageShow(url: url, title: title)
        }
    }
}

/// The kept page a page shows full screen, set by a tap on its card.
struct KeptPageShow: Identifiable, Equatable {
    let url: URL
    let title: String

    var id: URL { url }
}

/// A kept page full screen: the copy drawn by WebKit from the workspace's file,
/// with no script run and nothing fetched from the web, a picture the copy kept
/// by its web address left out. A link in it opens in the browser, as the Mac's
/// copy opens there. The close button is where Quick Look and the video player keep theirs.
struct KeptPageViewer: View {
    let page: KeptPageShow

    @Environment(\.dismiss) private var dismiss
    @State private var loaded: Loaded?

    enum Loaded {
        case copy(Data, WKContentRuleList)
        case failed
    }

    var body: some View {
        NavigationStack {
            Group {
                switch loaded {
                case .copy(let html, let rules):
                    KeptPageWeb(html: html, rules: rules)
                        .ignoresSafeArea(edges: .bottom)
                case .failed:
                    ContentUnavailableView(
                        "Aleph on iPhone can’t show this kept page",
                        systemImage: "doc.questionmark",
                        description: Text("Its copy in the workspace folder can’t be read. Open it on the Mac.")
                    )
                case nil:
                    Color.clear
                }
            }
            .navigationTitle(page.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .task { loaded = await Self.load(page.url) }
    }

    /// The copy's bytes and the rules that keep it off the web, or `.failed`.
    private static func load(_ url: URL) async -> Loaded {
        guard let html = await read(url), let rules = await KeptPageRules.offline() else { return .failed }
        return .copy(html, rules)
    }

    /// The copy read whole, off the main thread: WebKit draws it from these bytes, so its process never reads the folder.
    @concurrent private static func read(_ url: URL) async -> Data? {
        try? Data(contentsOf: url, options: .mappedIfSafe)
    }
}

/// The rules WebKit holds a kept page to: every load is refused but the page's
/// own, and what it carries inside it (`data:` pictures, styles and fonts).
enum KeptPageRules {
    /// The rules as WebKit's content blocker reads them, in order: block every
    /// address, then let through what is no address on the web.
    static let json = """
    [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
     {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
     {"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}}]
    """

    private static var compiled: WKContentRuleList?

    /// The rules, compiled once a launch.
    static func offline() async -> WKContentRuleList? {
        if let compiled { return compiled }
        let rules = try? await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "aleph-kept-page-offline", encodedContentRuleList: json)
        compiled = rules
        return rules
    }
}

/// The copy in a web view: no script, no store kept between pages, and every
/// load past the page's own refused by `KeptPageRules`.
private struct KeptPageWeb: UIViewRepresentable {
    let html: Data
    let rules: WKContentRuleList

    func makeCoordinator() -> Links { Links() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(rules)
        configuration.dataDetectorTypes = []
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = context.coordinator
        web.allowsLinkPreview = false
        // The page's own colours, as a browser shows it, behind it while it draws.
        web.isOpaque = false
        // `about:blank` stands for the copy's address; its `<base>` gives its links their site.
        web.load(html, mimeType: "text/html", characterEncodingName: "utf-8", baseURL: URL(string: "about:blank")!)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    /// Lets the copy itself load, and sends a link that is tapped to the browser.
    final class Links: NSObject, WKNavigationDelegate {
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            if url.scheme == "about" { return .allow }
            if action.navigationType == .linkActivated, let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) {
                await UIApplication.shared.open(url)
            }
            return .cancel
        }
    }
}
