// HarnessBar: a small dot in the Mac menu bar that lights up when something needs you.
// It reads the dashboard's "Needs you" list (http://127.0.0.1:8787/api/monitor/overview) every 5 seconds.
//   bright cyan dot + count   something new is waiting
//   dim dot + count           things are waiting, but you've already looked
//   hollow gray dot           nothing waiting (or the dashboard is off)
// Click it to see the list; click an item to open it. Built and started by ./menubar on
import AppKit

let base = URL(string: "http://127.0.0.1:8787")!
let cyan = NSColor(srgbRed: 0.24, green: 0.91, blue: 1.0, alpha: 1)

struct Alert: Decodable {
    let level: String
    let title: String
    let subject: String
    let detail: String?
    let ts: String
    let open: String?      // a Claude Code session to resume in Terminal
    let handoff: String?   // a long chat the harness can hand off to a fresh one
    let change: String?    // a change waiting on the Changes tab
    var key: String { "\(title)|\(subject)|\(ts)" }
}
struct Overview: Decodable { let needs_you: [Alert] }

final class Bar: NSObject, NSMenuDelegate {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    var alerts: [Alert] = []
    var online = false
    var seen: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "seen") ?? [])

    override init() {
        super.init()
        let menu = NSMenu()
        menu.delegate = self
        item.menu = menu
        draw()
        refresh()
        Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.refresh() }
    }

    func refresh() {
        var req = URLRequest(url: base.appendingPathComponent("api/monitor/overview"))
        req.timeoutInterval = 4
        URLSession.shared.dataTask(with: req) { data, _, _ in
            let parsed = data.flatMap { try? JSONDecoder().decode(Overview.self, from: $0) }
            DispatchQueue.main.async {
                self.online = parsed != nil
                self.alerts = parsed?.needs_you ?? []
                self.draw()
            }
        }.resume()
    }

    func draw() {
        let unseen = alerts.contains { !seen.contains($0.key) }
        let dot = alerts.isEmpty ? "○" : "●"
        let color: NSColor = alerts.isEmpty ? .tertiaryLabelColor : unseen ? cyan : .secondaryLabelColor
        let text = NSMutableAttributedString(string: dot, attributes: [.foregroundColor: color,
                                                                       .font: NSFont.systemFont(ofSize: 13)])
        if !alerts.isEmpty {
            text.append(NSAttributedString(string: " \(alerts.count)", attributes: [
                .foregroundColor: unseen ? NSColor.labelColor : NSColor.secondaryLabelColor,
                .font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: unseen ? .semibold : .regular)]))
        }
        item.button?.attributedTitle = text
        item.button?.toolTip = online ? "Harness: \(alerts.count) waiting" : "Harness dashboard is off"
    }

    // Build the list when it's clicked, and count everything in it as seen.
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        if !online {
            menu.addItem(withTitle: "Harness dashboard is off", action: nil, keyEquivalent: "")
        } else if alerts.isEmpty {
            menu.addItem(withTitle: "Nothing needs you", action: nil, keyEquivalent: "")
        } else {
            let header = NSMenuItem(title: "NEEDS YOU", action: nil, keyEquivalent: "")
            header.attributedTitle = NSAttributedString(string: "NEEDS YOU", attributes: [
                .font: NSFont.systemFont(ofSize: 10, weight: .semibold), .foregroundColor: NSColor.secondaryLabelColor])
            menu.addItem(header)
            for (i, a) in alerts.prefix(10).enumerated() {
                if i > 0 { menu.addItem(.separator()) }
                // Line 1: what it is. Lines below: the details, wrapped so nothing gets cut off.
                let dot = seen.contains(a.key) ? "    " : "●  "
                let head = NSMutableAttributedString(string: dot, attributes: [.foregroundColor: cyan, .font: NSFont.systemFont(ofSize: 11)])
                head.append(NSAttributedString(string: a.subject, attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .medium)]))
                addRow(menu, head, tag: i, tip: a.detail)
                let tone: NSColor = a.level == "info" ? .secondaryLabelColor : .systemOrange
                var lines = [a.title.capitalized]
                if let d = a.detail { lines += wrap(d, 56).prefix(3) }
                for line in lines {
                    addRow(menu, NSAttributedString(string: "      " + line, attributes: [.font: NSFont.systemFont(ofSize: 11), .foregroundColor: tone]),
                           tag: i, tip: a.detail)
                }
                if a.handoff != nil {
                    let row = NSMenuItem(title: "", action: #selector(handOff(_:)), keyEquivalent: "")
                    row.target = self
                    row.tag = i
                    row.attributedTitle = NSAttributedString(string: "      ↻  Hand off for me", attributes: [
                        .font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: cyan])
                    row.toolTip = "Writes a handoff note to the brain, closes this chat and starts a fresh one that reads it"
                    menu.addItem(row)
                }
            }
        }
        menu.addItem(.separator())
        let open = NSMenuItem(title: "Open Harness", action: #selector(openHarness), keyEquivalent: "")
        open.target = self
        menu.addItem(open)
        let quit = NSMenuItem(title: "Quit menu bar dot", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        menu.addItem(quit)

        seen.formUnion(alerts.map(\.key))
        let current = Set(alerts.map(\.key))
        seen = seen.intersection(current)  // forget things that are no longer waiting
        UserDefaults.standard.set(Array(seen), forKey: "seen")
        draw()
    }

    func addRow(_ menu: NSMenu, _ title: NSAttributedString, tag: Int, tip: String?) {
        let row = NSMenuItem(title: "", action: #selector(openAlert(_:)), keyEquivalent: "")
        row.target = self
        row.tag = tag
        row.attributedTitle = title
        row.toolTip = tip
        menu.addItem(row)
    }

    func wrap(_ text: String, _ width: Int) -> [String] {
        var lines: [String] = [], line = ""
        for word in text.split(separator: " ") {
            if line.count + word.count + 1 > width, !line.isEmpty { lines.append(line); line = "" }
            line += (line.isEmpty ? "" : " ") + word
        }
        if !line.isEmpty { lines.append(line) }
        return lines
    }

    @objc func handOff(_ sender: NSMenuItem) {
        guard sender.tag < alerts.count, let session = alerts[sender.tag].handoff else { return }
        var req = URLRequest(url: base.appendingPathComponent("api/sessions/\(session)/handoff"))
        req.httpMethod = "POST"
        URLSession.shared.dataTask(with: req) { [weak self] _, _, _ in DispatchQueue.main.async { self?.refresh() } }.resume()
    }

    @objc func openAlert(_ sender: NSMenuItem) {
        guard sender.tag < alerts.count else { return }
        let a = alerts[sender.tag]
        if let session = a.open {  // resume that Claude Code session in Terminal
            var req = URLRequest(url: base.appendingPathComponent("api/sessions/\(session)/open"))
            req.httpMethod = "POST"
            URLSession.shared.dataTask(with: req).resume()
        } else {
            openHarness()
        }
    }

    @objc func openHarness() {
        let app = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/Harness.app")
        if FileManager.default.fileExists(atPath: app.path) {
            NSWorkspace.shared.openApplication(at: app, configuration: .init())
        } else {
            NSWorkspace.shared.open(base)
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)  // menu bar only: no Dock icon, no window
let bar = Bar()
app.run()
