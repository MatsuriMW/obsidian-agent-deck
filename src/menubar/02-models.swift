// MARK: - Snapshot

struct MenuSession: Decodable, Identifiable {
    let id: String
    let sid: String?
    let pinned: Bool?
    let agent: String
    let agentName: String
    let agentShort: String?
    let color: String
    let glyph: String
    let title: String
    let detail: String
    let state: String
    let stateLabel: String
    let primary: Bool
    let url: String?
    let copy: String?
    let keyword: String?
    let keywordLabel: String?
    let project: String?
    let step: String?
    let ago: String?

    var resolvedSid: String {
        if let sid = sid, !sid.isEmpty { return sid }
        if let colon = id.firstIndex(of: ":") {
            return String(id[id.index(after: colon)...])
        }
        return id
    }

    var isPinned: Bool {
        pinned == true
    }

    var keywordCode: String {
        if let keyword = keyword, !keyword.isEmpty { return keyword }
        return DeckKeywords.code(for: state)
    }

    var keywordZh: String {
        if let label = keywordLabel, !label.isEmpty { return label }
        return DeckKeywords.style(for: keywordCode).zh
    }

    // WorkBuddy sometimes stores a bare XML-wrapped tool prompt as the title.
    var displayTitle: String {
        var text = title
        for tag in ["<user_query>", "</user_query>", "<user_request>", "</user_request>"] {
            text = text.replacingOccurrences(of: tag, with: "")
        }
        if let open = text.firstIndex(of: "<"), let close = text[open...].firstIndex(of: ">") {
            text.removeSubrange(open...close)
        }
        text = text.replacingOccurrences(of: "\n", with: " ")
        text = text.split(separator: " ").joined(separator: " ")
        return text.isEmpty ? title : text
    }

    var hasStructuredMeta: Bool {
        (project?.isEmpty == false) || (step?.isEmpty == false) || (ago?.isEmpty == false)
    }

    var shortAgent: String {
        if let s = agentShort, !s.isEmpty { return s }
        switch agent {
        case "claude": return "Claude"
        case "codex": return "Codex"
        case "workbuddy": return "WorkBuddy"
        case "dsh": return "DSH"
        case "hermes": return "Hermes"
        case "minimax": return "MiniMax"
        case "qwenwork": return "千问办公"
        case "cursor": return "Grok Build"
        case "trae": return "Trae"
        case "grokbot": return "Grok Bot"
        case "t3code": return "T3 Code"
        case "cindy": return "Cindy"
        case "orca": return "Orca"
        case "muse": return "Muse"
        case "kimicode": return "Kimi Code"
        case "doubaowork": return "豆包工作"
        case "gemini": return "Gemini CLI"
        case "chatcut": return "ChatCut"
        case "teleagent": return "TeleAgent"
        default: return agentName
        }
    }
}

struct MenuGroup: Decodable, Identifiable {
    let id: String
    let name: String
    let tone: String?
    let attention: Bool?
    let running: Int?
    let waiting: Int?
    let issue: Int?
    let agents: [String]?
    let sessions: [MenuSession]
}

struct MenuAgent: Decodable, Identifiable {
    let id: String
    let short: String
    let name: String
    let color: String
    let glyph: String
    let running: Int
    let waiting: Int
    let primary: Bool
    let today: String?
}

/// One number in the panel header (label above, value below). The plugin decides which ones to send.
struct MenuStat: Decodable {
    let label: String
    let value: String
}

// MARK: - Localized labels

/// The plugin sends a `labels` map (Chinese source string -> text in the app
/// language) with every snapshot. Anything missing keeps the Chinese literal
/// below, so an older snapshot or an untranslated string still renders.
enum DeckLabels {
    static var table: [String: String] = [:]
}

/// Localized UI text. `vars` fills `{name}` placeholders so a translated string
/// can put the numbers where English needs them.
func L(_ zh: String, _ vars: [String: String] = [:]) -> String {
    var text = DeckLabels.table[zh] ?? zh
    for (name, value) in vars {
        text = text.replacingOccurrences(of: "{\(name)}", with: value)
    }
    return text
}

struct MenuState: Decodable {
    let updatedAt: Double
    let short: String
    let summary: String
    let usage: String?
    let hotkey: String?
    let running: Int
    let waiting: Int
    let nowGroupBy: String?
    let projectGroups: [MenuGroup]?
    let statusGroups: [MenuGroup]?
    let sessions: [MenuSession]
    let agents: [MenuAgent]?
    let stats: [MenuStat]?
    /// Chinese source string -> localized text, filled by the plugin.
    let labels: [String: String]?

    static var empty: MenuState {
        MenuState(updatedAt: 0, short: "Agent Deck", summary: L("等待 Agent Deck…"), usage: nil, hotkey: nil, running: 0, waiting: 0, nowGroupBy: "project", projectGroups: nil, statusGroups: nil, sessions: [], agents: [], stats: nil, labels: nil)
    }

    var needsApproval: Int {
        sessions.filter { $0.state == "needs-approval" }.count
    }

    var usageLine: String {
        if let usage = usage, !usage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return usage
        }
        let parts = summary
            .split(separator: "·")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && !$0.contains(L("在跑")) && !$0.contains(L("等你")) }
        if parts.isEmpty {
            return summary.isEmpty ? L("等待 Agent Deck…") : summary
        }
        return parts.joined(separator: " · ")
    }
}

final class MenuModel: ObservableObject {
    @Published var state: MenuState = .empty
    @Published var panelVisible = false
    @Published var panelPinned: Bool
    @Published var optimisticPins: [String: (pinned: Bool, at: Double)] = [:]
    @Published var optimisticGroupBy: (mode: String, at: Double)? = nil
    @Published var collapsedGroups: [String: Set<String>] = [:]
    let statePath: String
    let sockPath: String
    let showPath: String
    let cmdDir: String
    let parentPid: Int32
    var timer: Timer?
    let ipcClient: MenuSocketClient
    var onUpdate: (() -> Void)?
    var onShowRequest: (() -> Void)?
    var onPinModeChanged: (() -> Void)?
    private var lastShowAt = Date().timeIntervalSince1970
    private var lastStateMtime: Date?

    private static let panelPinnedKey = "AgentDeckPanelPinned"
    private static let pinnedXKey = "AgentDeckPinnedX"
    private static let pinnedYKey = "AgentDeckPinnedY"
    private static let hasPinnedOriginKey = "AgentDeckHasPinnedOrigin"

    init(statePath: String, sockPath: String = "", parentPid: Int32) {
        self.statePath = statePath
        let baseDir = URL(fileURLWithPath: statePath).deletingLastPathComponent()
        self.sockPath = sockPath.isEmpty ? baseDir.appendingPathComponent("menubar.sock").path : sockPath
        self.showPath = baseDir.appendingPathComponent("show-panel").path
        self.cmdDir = baseDir.appendingPathComponent("cmds").path
        self.parentPid = parentPid
        self.ipcClient = MenuSocketClient(sockPath: self.sockPath)
        self.panelPinned = UserDefaults.standard.bool(forKey: Self.panelPinnedKey)
    }

    var savedPinnedOrigin: NSPoint? {
        guard UserDefaults.standard.bool(forKey: Self.hasPinnedOriginKey) else { return nil }
        return NSPoint(
            x: UserDefaults.standard.double(forKey: Self.pinnedXKey),
            y: UserDefaults.standard.double(forKey: Self.pinnedYKey)
        )
    }

    func savePinnedOrigin(_ origin: NSPoint) {
        UserDefaults.standard.set(origin.x, forKey: Self.pinnedXKey)
        UserDefaults.standard.set(origin.y, forKey: Self.pinnedYKey)
        UserDefaults.standard.set(true, forKey: Self.hasPinnedOriginKey)
    }

    func togglePanelPin() {
        panelPinned.toggle()
        UserDefaults.standard.set(panelPinned, forKey: Self.panelPinnedKey)
        onPinModeChanged?()
    }

    func isSessionPinned(_ session: MenuSession) -> Bool {
        if let entry = optimisticPins[session.resolvedSid] { return entry.pinned }
        return session.isPinned
    }

    var activeGroupBy: String {
        let mode = optimisticGroupBy?.mode ?? state.nowGroupBy ?? "project"
        return (mode == "project" || mode == "status" || mode == "flat") ? mode : "project"
    }

    func activeGroups() -> [MenuGroup] {
        switch activeGroupBy {
        case "project": return state.projectGroups ?? []
        case "status": return state.statusGroups ?? []
        default: return []
        }
    }

    func orderedFlatSessions() -> [MenuSession] {
        let pinned = state.sessions.filter { isSessionPinned($0) }
        let rest = state.sessions.filter { !isSessionPinned($0) }
        return pinned + rest
    }

    var visibleSessionCount: Int {
        switch activeGroupBy {
        case "flat":
            return state.sessions.count
        default:
            let groups = activeGroups()
            if !groups.isEmpty {
                return groups.reduce(0) { $0 + $1.sessions.count }
            }
            return (state.projectGroups == nil && state.statusGroups == nil) ? state.sessions.count : 0
        }
    }

    func isGroupCollapsed(_ mode: String, _ id: String) -> Bool {
        collapsedGroups[mode]?.contains(id) == true
    }

    func toggleGroupCollapsed(_ mode: String, _ id: String) {
        var set = collapsedGroups[mode] ?? []
        if set.contains(id) { set.remove(id) } else { set.insert(id) }
        collapsedGroups[mode] = set
        onUpdate?()
    }

    func setGroupBy(_ mode: String) {
        guard mode == "project" || mode == "status" || mode == "flat", mode != activeGroupBy else { return }
        let nowMs = Date().timeIntervalSince1970 * 1000
        optimisticGroupBy = (mode, nowMs)
        onUpdate?()
        sendCommand(["action": "setNowGroupBy", "mode": mode], stampMs: nowMs)
    }

    func togglePinSession(_ session: MenuSession) {
        let sid = session.resolvedSid
        let next = !isSessionPinned(session)
        let nowMs = Date().timeIntervalSince1970 * 1000
        optimisticPins[sid] = (next, nowMs)
        onUpdate?()
        sendCommand(["action": "togglePin", "sid": sid, "pinned": next], stampMs: nowMs)
    }

    private func sendCommand(_ payload: [String: Any], stampMs: Double) {
        var frame = payload
        frame["type"] = "cmd"
        frame["id"] = UUID().uuidString
        if ipcClient.sendCommand(frame) { return }
        let fm = FileManager.default
        try? fm.createDirectory(atPath: cmdDir, withIntermediateDirectories: true)
        if let data = try? JSONSerialization.data(withJSONObject: payload) {
            let name = "\(Int64(stampMs))-\(UUID().uuidString.prefix(8)).json"
            let url = URL(fileURLWithPath: cmdDir).appendingPathComponent(name)
            try? data.write(to: url, options: .atomic)
        }
    }

    func start() {
        lastShowAt = Date().timeIntervalSince1970
        ipcClient.onState = { [weak self] next in
            self?.applySnapshot(next)
        }
        ipcClient.onShow = { [weak self] in
            self?.onShowRequest?()
        }
        ipcClient.connectIfNeeded(force: true)
        reload()
        let t = Timer.scheduledTimer(withTimeInterval: 2.5, repeats: true) { [weak self] _ in
            self?.tick()
        }
        t.tolerance = 0.5
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func tick() {
        if parentPid > 0 && kill(parentPid, 0) != 0 {
            ipcClient.disconnect()
            NSApp.terminate(nil)
            return
        }
        ipcClient.connectIfNeeded()
        if !ipcClient.isConnected {
            reload()
            checkShowRequest()
        }
    }

    func checkShowRequest() {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: showPath),
              let date = attributes[.modificationDate] as? Date else { return }
        let stamp = date.timeIntervalSince1970
        if stamp > lastShowAt {
            lastShowAt = stamp
            onShowRequest?()
        }
    }

    func reload() {
        // 文件没动就不读不解码；插件只在状态变了时才重写它
        let mtime = (try? FileManager.default.attributesOfItem(atPath: statePath))?[.modificationDate] as? Date
        if let mtime = mtime, mtime == lastStateMtime { return }
        lastStateMtime = mtime
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: statePath)),
              let next = try? JSONDecoder().decode(MenuState.self, from: data) else { return }
        applySnapshot(next)
    }

    func applySnapshot(_ next: MenuState) {
        if next.updatedAt != state.updatedAt {
            DeckLabels.table = next.labels ?? [:]
            state = next
            for (sid, entry) in optimisticPins {
                let matched = next.sessions.first(where: { $0.resolvedSid == sid })?.isPinned == entry.pinned
                if matched || next.updatedAt > entry.at + 4000 {
                    optimisticPins.removeValue(forKey: sid)
                }
            }
            if let opt = optimisticGroupBy, next.nowGroupBy == opt.mode || next.updatedAt > opt.at + 4000 {
                optimisticGroupBy = nil
            }
            onUpdate?()
        }
    }
}
