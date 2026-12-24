#if DEBUG
import Foundation

/// A step of a walk for the page on top: its search opens or closes, or words are typed in its field. `n` counts
/// the steps, so the same step twice is still a change.
struct SearchAsk: Equatable {
    enum Step: Equatable {
        case open, close
        case type(String)
    }

    let step: Step
    let n: Int
}

/// `-AlephSearchWalk open,type:pear,result,back,close` drives Search step by step, one step every 1.5 s once
/// search is ready, to record its motion with `simctl io recordVideo` (backlog #1889): `open` and `close` the
/// search of the page on top, `type:<words>` types them in its field a letter at a time, `result` opens the first
/// result's page, `back` goes back one page, and any other word, such as `wait`, only takes its turn. It sets the
/// state the field and a result's tap set.
enum SearchWalk {
    static func run(graph: Graph, nav: Navigator) async {
        guard let walk = UserDefaults.standard.string(forKey: "AlephSearchWalk") else { return }
        while !graph.search.isReady { try? await Task.sleep(for: .milliseconds(200)) }
        var n = 0
        func ask(_ step: SearchAsk.Step) {
            n += 1
            nav.searchAsk = SearchAsk(step: step, n: n)
        }
        for step in walk.split(separator: ",").map(String.init) {
            try? await Task.sleep(for: .milliseconds(1500))
            log(String(format: "search walk at %.3f: %@", Date().timeIntervalSince1970, step))
            switch step {
            case "open": ask(.open)
            case "close": ask(.close)
            case "result":
                if let first = graph.search.search(nav.query).results.first { nav.open(first.id) }
            case "back":
                if !nav.path.isEmpty { nav.path.removeLast() }
            default:
                guard step.hasPrefix("type:") else { continue }
                var typed = ""
                for letter in step.dropFirst(5) {
                    typed.append(letter)
                    ask(.type(typed))
                    try? await Task.sleep(for: .milliseconds(120))
                }
            }
        }
    }
}
#endif
