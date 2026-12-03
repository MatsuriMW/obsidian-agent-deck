// MARK: - Panel + app

final class DeckPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

struct DeckHotKey {
    static let defaultSpec = "control+option+command+D"

    let canonical: String
    let keyCode: UInt32
    let modifiers: UInt32

    static func parse(_ raw: String?) -> DeckHotKey? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        var modifiers: UInt32 = 0
        var keyName: String?

        for token in raw.split(separator: "+") {
            let token = token.trimmingCharacters(in: .whitespaces).lowercased()
            switch token {
            case "control", "ctrl", "⌃":
                modifiers |= UInt32(controlKey)
            case "option", "alt", "⌥":
                modifiers |= UInt32(optionKey)
            case "shift", "⇧":
                modifiers |= UInt32(shiftKey)
            case "command", "cmd", "⌘":
                modifiers |= UInt32(cmdKey)
            default:
                if !token.isEmpty { keyName = token.uppercased() }
            }
        }

        guard let keyName = keyName, let keyCode = keyCodes[keyName] else { return nil }
        let required = UInt32(controlKey | optionKey | cmdKey)
        guard modifiers & required != 0 else { return nil }

        var parts: [String] = []
        if modifiers & UInt32(controlKey) != 0 { parts.append("control") }
        if modifiers & UInt32(optionKey) != 0 { parts.append("option") }
        if modifiers & UInt32(shiftKey) != 0 { parts.append("shift") }
        if modifiers & UInt32(cmdKey) != 0 { parts.append("command") }
        parts.append(keyName)

        return DeckHotKey(
            canonical: parts.joined(separator: "+"),
            keyCode: keyCode,
            modifiers: modifiers
        )
    }

    private static let keyCodes: [String: UInt32] = [
        "A": UInt32(kVK_ANSI_A), "B": UInt32(kVK_ANSI_B), "C": UInt32(kVK_ANSI_C),
        "D": UInt32(kVK_ANSI_D), "E": UInt32(kVK_ANSI_E), "F": UInt32(kVK_ANSI_F),
        "G": UInt32(kVK_ANSI_G), "H": UInt32(kVK_ANSI_H), "I": UInt32(kVK_ANSI_I),
        "J": UInt32(kVK_ANSI_J), "K": UInt32(kVK_ANSI_K), "L": UInt32(kVK_ANSI_L),
        "M": UInt32(kVK_ANSI_M), "N": UInt32(kVK_ANSI_N), "O": UInt32(kVK_ANSI_O),
        "P": UInt32(kVK_ANSI_P), "Q": UInt32(kVK_ANSI_Q), "R": UInt32(kVK_ANSI_R),
        "S": UInt32(kVK_ANSI_S), "T": UInt32(kVK_ANSI_T), "U": UInt32(kVK_ANSI_U),
        "V": UInt32(kVK_ANSI_V), "W": UInt32(kVK_ANSI_W), "X": UInt32(kVK_ANSI_X),
        "Y": UInt32(kVK_ANSI_Y), "Z": UInt32(kVK_ANSI_Z),
        "0": UInt32(kVK_ANSI_0), "1": UInt32(kVK_ANSI_1), "2": UInt32(kVK_ANSI_2),
        "3": UInt32(kVK_ANSI_3), "4": UInt32(kVK_ANSI_4), "5": UInt32(kVK_ANSI_5),
        "6": UInt32(kVK_ANSI_6), "7": UInt32(kVK_ANSI_7), "8": UInt32(kVK_ANSI_8),
        "9": UInt32(kVK_ANSI_9),
        "F1": UInt32(kVK_F1), "F2": UInt32(kVK_F2), "F3": UInt32(kVK_F3),
        "F4": UInt32(kVK_F4), "F5": UInt32(kVK_F5), "F6": UInt32(kVK_F6),
        "F7": UInt32(kVK_F7), "F8": UInt32(kVK_F8), "F9": UInt32(kVK_F9),
        "F10": UInt32(kVK_F10), "F11": UInt32(kVK_F11), "F12": UInt32(kVK_F12),
    ]
}

private func deckHotKeyHandler(
    _ callRef: EventHandlerCallRef?,
    _ event: EventRef?,
    _ userData: UnsafeMutableRawPointer?
) -> OSStatus {
    guard let userData = userData else { return noErr }
    let delegate = Unmanaged<AppDelegate>.fromOpaque(userData).takeUnretainedValue()
    // 快捷键按一下开、再按一下收
    delegate.togglePanel()
    return noErr
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var statusItem: NSStatusItem!
    var panel: DeckPanel!
    var model: MenuModel!
    var hosting: NSHostingView<DeckView>!
    var container: NSView!
    var statePath: String = NSString(string: "~/.agent-deck/menubar.json").expandingTildeInPath
    var sockPath: String = ""
    var parentPid: Int32 = 0
    var preview = false
    var monitors: [Any] = []
    var dismissObserver: NSObjectProtocol?
    var hotKeyRef: EventHotKeyRef?
    var hotKeyHandler: EventHandlerRef?
    var currentHotKey = ""
    var hotKeySequence: UInt32 = 1
    var isProgrammaticLayout = false

    let panelWidth: CGFloat = 436

    /// Carbon hotkeys work even when the status item is hidden and do not need
    /// Accessibility access. The plugin sends the user's choice in menubar.json.
    func installHotKeyHandler() {
        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        _ = InstallEventHandler(
            GetApplicationEventTarget(),
            deckHotKeyHandler,
            1,
            &eventType,
            Unmanaged.passUnretained(self).toOpaque(),
            &hotKeyHandler
        )
        applyHotKey(DeckHotKey.defaultSpec)
    }

    func applyHotKey(_ raw: String?) {
        guard let spec = DeckHotKey.parse(raw) ?? DeckHotKey.parse(DeckHotKey.defaultSpec) else { return }
        if spec.canonical == currentHotKey, hotKeyRef != nil { return }

        hotKeySequence += 1
        let hotKeyID = EventHotKeyID(signature: OSType(0x41444B31), id: hotKeySequence)
        var newRef: EventHotKeyRef?
        let status = RegisterEventHotKey(
            spec.keyCode,
            spec.modifiers,
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &newRef
        )

        if status == noErr, let newRef = newRef {
            if let oldRef = hotKeyRef { UnregisterEventHotKey(oldRef) }
            hotKeyRef = newRef
            currentHotKey = spec.canonical
            return
        }

        // The requested combination is taken. Keep the previous shortcut if we
        // have one; otherwise fall back to the default.
        if hotKeyRef == nil, let fallback = DeckHotKey.parse(DeckHotKey.defaultSpec), fallback.canonical != spec.canonical {
            hotKeySequence += 1
            let fallbackID = EventHotKeyID(signature: OSType(0x41444B31), id: hotKeySequence)
            _ = RegisterEventHotKey(
                fallback.keyCode,
                fallback.modifiers,
                fallbackID,
                GetApplicationEventTarget(),
                0,
                &hotKeyRef
            )
            currentHotKey = fallback.canonical
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = CommandLine.arguments
        if let i = args.firstIndex(of: "--state"), i + 1 < args.count { statePath = args[i + 1] }
        if let i = args.firstIndex(of: "--socket"), i + 1 < args.count { sockPath = args[i + 1] }
        if let i = args.firstIndex(of: "--parent"), i + 1 < args.count { parentPid = Int32(args[i + 1]) ?? 0 }
        if let i = args.firstIndex(of: "--appearance"), i + 1 < args.count {
            NSApp.appearance = NSAppearance(named: args[i + 1] == "dark" ? .darkAqua : .aqua)
        }
        preview = args.contains("--preview")
        var pidPath = ""
        if let i = args.firstIndex(of: "--pidfile"), i + 1 < args.count { pidPath = args[i + 1] }

        model = MenuModel(statePath: statePath, sockPath: sockPath, parentPid: parentPid)

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.behavior = .removalAllowed
        statusItem.isVisible = true
        if let button = statusItem.button {
            if let image = lucideImage(lucideWandSVG, 18) {
                button.image = image
            } else {
                let image = NSImage(systemSymbolName: "sparkles", accessibilityDescription: "Agent Deck")
                image?.isTemplate = true
                button.image = image
            }
            button.imagePosition = .imageOnly
            button.title = ""
            button.toolTip = "Agent Deck"
            button.target = self
            button.action = #selector(togglePanel)
        }

        hostPanel()
        if !preview { installHotKeyHandler() }

        dismissObserver = NotificationCenter.default.addObserver(
            forName: .agentDeckDismiss, object: nil, queue: .main
        ) { [weak self] _ in
            if self?.model.panelPinned != true {
                self?.hidePanel()
            }
        }

        model.onUpdate = { [weak self] in self?.refresh() }
        model.onShowRequest = { [weak self] in self?.showPanel() }
        model.onPinModeChanged = { [weak self] in self?.applyPinnedWindowBehavior(userTriggered: true) }
        model.start()
        refresh()
        forceDisplay()
        applyPinnedWindowBehavior(userTriggered: false)
        // Write the pid file only after lastShowAt has been recorded, so an
        // Obsidian command that waits for this pid cannot race the listener.
        if !pidPath.isEmpty {
            try? "\(getpid())".write(toFile: pidPath, atomically: true, encoding: .utf8)
        }

        if preview {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) { [weak self] in
                self?.showPanel()
            }
        } else if model.panelPinned {
            DispatchQueue.main.async { [weak self] in
                self?.showPanel(activate: false)
            }
        }
    }

    func hostPanel() {
        let root = DeckView(model: model)
        hosting = NSHostingView(rootView: root)
        hosting.wantsLayer = true
        hosting.autoresizingMask = [.width, .height]

        // A plain container keeps NSHostingView's intrinsic height from
        // resizing the borderless window (maxHeight: .infinity otherwise asks
        // for the whole screen).
        container = NSView(frame: NSRect(x: 0, y: 0, width: panelWidth, height: 500))
        container.wantsLayer = true
        hosting.frame = container.bounds
        container.addSubview(hosting)

        panel = DeckPanel(
            contentRect: NSRect(x: 0, y: 0, width: panelWidth, height: 500),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.delegate = self
        panel.contentView = container
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.isMovable = false
        panel.isMovableByWindowBackground = false
        panel.isReleasedWhenClosed = false
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    }

    func applyPinnedWindowBehavior(userTriggered: Bool) {
        let pinned = model.panelPinned
        panel.level = pinned ? .floating : .statusBar
        panel.isMovable = pinned
        panel.isMovableByWindowBackground = pinned
        if pinned {
            removeMonitors()
            if userTriggered, panel.isVisible {
                // Pinning locks the panel right where it currently is instead of jumping to a stale saved coordinate.
                model.savePinnedOrigin(NSPoint(x: panel.frame.minX, y: panel.frame.maxY))
            }
        } else if panel.isVisible {
            installMonitors()
            layoutPanel()
        }
    }

    func windowDidMove(_ notification: Notification) {
        // Only record user-initiated drags; ignore programmatic layout or macOS space/display shifts.
        guard !isProgrammaticLayout, model.panelPinned, panel.isVisible, NSEvent.pressedMouseButtons != 0 else { return }
        model.savePinnedOrigin(NSPoint(x: panel.frame.minX, y: panel.frame.maxY))
    }

    func refresh() {
        let height = panelHeightForScreen()
        let resized = abs(panel.frame.height - height) > 0.5
        if panel.isVisible {
            if model.panelPinned {
                // Keep a pinned panel anchored in place; only resize downward from its top-left when height changes.
                if resized {
                    resizePinnedPanel(to: height)
                    forceDisplay()
                }
            } else {
                if resized {
                    isProgrammaticLayout = true
                    panel.setContentSize(NSSize(width: panelWidth, height: height))
                    isProgrammaticLayout = false
                }
                layoutPanel()
                if resized { forceDisplay() }
            }
        } else if resized {
            isProgrammaticLayout = true
            panel.setContentSize(NSSize(width: panelWidth, height: height))
            isProgrammaticLayout = false
        }
        if hotKeyHandler != nil {
            applyHotKey(model.state.hotkey)
        }
    }

    func resizePinnedPanel(to height: CGFloat) {
        let anchor = model.savedPinnedOrigin ?? NSPoint(x: panel.frame.minX, y: panel.frame.maxY)
        let screen = screenForPinnedAnchor(anchor)
        var x = anchor.x
        var y = anchor.y - height
        if let visible = screen?.visibleFrame {
            x = min(max(x, visible.minX + 8), visible.maxX - panelWidth - 8)
            if y < visible.minY + 8 { y = visible.minY + 8 }
            if y + height > visible.maxY - 4 { y = visible.maxY - 4 - height }
        }
        setPanelFrame(NSRect(x: x.rounded(), y: y.rounded(), width: panelWidth, height: height.rounded()))
    }

    func screenForPinnedAnchor(_ topLeft: NSPoint) -> NSScreen? {
        let probe = NSPoint(x: topLeft.x + panelWidth / 2, y: topLeft.y - 20)
        return NSScreen.screens.first(where: { $0.frame.contains(probe) })
            ?? panel.screen
            ?? NSScreen.main
    }

    func panelHeightForScreen() -> CGFloat {
        let desired = desiredHeight()
        let screen = (model.panelPinned ? panel.screen : statusItem.button?.window?.screen) ?? NSScreen.main
        if let screen = screen {
            return min(desired, screen.visibleFrame.height - 24)
        }
        return desired
    }

    /// Keep this in sync with the SwiftUI blocks above so the panel grows and
    /// shrinks tightly with the actual visible groups and tasks.
    func desiredHeight() -> CGFloat {
        let count = model.visibleSessionCount
        let agentRows = max(1, ((model.state.agents?.count ?? 0) + 1) / 2)
        let headerBlock: CGFloat = 112 + CGFloat(agentRows - 1) * 21 + (model.state.needsApproval > 0 ? 27 : 0)
        let footer: CGFloat = 39
        if count == 0 { return headerBlock + 150 + footer + 2 }

        let mode = model.activeGroupBy
        let groups = (mode == "project" || mode == "status") ? model.activeGroups() : []
        var cardSlots = 0
        var headerCount = 0
        if !groups.isEmpty {
            for g in groups {
                headerCount += 1
                if !model.isGroupCollapsed(mode, g.id) {
                    cardSlots += g.sessions.count
                }
            }
        }
        let shownCards = groups.isEmpty ? count : cardSlots
        let gaps = max(0, headerCount + shownCards - 1)
        let contentBody = 6 + CGFloat(headerCount) * 24 + CGFloat(gaps) * 4 + CGFloat(shownCards) * 48 + 10
        let body = max(56, contentBody)
        return min(720, headerBlock + body + footer + 2)
    }

    func setPanelFrame(_ rect: NSRect) {
        isProgrammaticLayout = true
        panel.setFrame(rect, display: true)
        isProgrammaticLayout = false
    }

    func layoutPanel() {
        let size = panel.frame.size

        // Preview builds are used for screenshots and can be launched while the
        // menu bar is crowded (the status item's window may not be on screen).
        if preview, let screen = NSScreen.main {
            let x = screen.frame.midX - size.width / 2
            let y = screen.frame.maxY - size.height - 42
            setPanelFrame(NSRect(x: x.rounded(), y: y.rounded(), width: size.width, height: size.height))
            return
        }

        if model.panelPinned, let topLeft = model.savedPinnedOrigin {
            let screen = screenForPinnedAnchor(topLeft)
            var x = topLeft.x
            var y = topLeft.y - size.height
            if let visible = screen?.visibleFrame {
                x = min(max(x, visible.minX + 8), visible.maxX - size.width - 8)
                if y < visible.minY + 8 { y = visible.minY + 8 }
                if y + size.height > visible.maxY - 4 { y = visible.maxY - 4 - size.height }
            }
            setPanelFrame(NSRect(x: x.rounded(), y: y.rounded(), width: size.width, height: size.height))
            return
        }

        guard let button = statusItem.button else { return }
        let screen = button.window?.screen ?? NSScreen.main
        let visible = screen?.visibleFrame

        // A status item hidden by a menu-bar manager lives in a tiny off-screen
        // window at (0, -22). Its frame is non-empty, so also check that it is
        // actually up in the menu bar before trusting it.
        var anchorX: CGFloat?
        var anchorTop: CGFloat?
        if let window = button.window {
            let rect = window.convertToScreen(button.convert(button.bounds, to: nil))
            let nearMenuBar = visible.map { rect.midY > $0.maxY - 40 && rect.midX > $0.minX && rect.midX < $0.maxX } ?? true
            if rect.width > 2, rect.height > 2, nearMenuBar {
                anchorX = rect.midX
                anchorTop = rect.minY
            }
        }

        // Fall back to the click position. If the accessibility click did not
        // move the pointer (or the item is hidden), use the top-right corner.
        if anchorX == nil {
            let mouse = NSEvent.mouseLocation
            if let visible = visible, mouse.y > visible.maxY - 40, mouse.x > visible.minX, mouse.x < visible.maxX {
                anchorX = mouse.x
            } else if let visible = visible {
                anchorX = visible.maxX - 120
            }
        }
        if anchorTop == nil { anchorTop = visible?.maxY }

        guard let ax = anchorX, let top = anchorTop else { return }
        var x = ax - size.width / 2
        var y = top - size.height - 6
        if let visible = visible {
            x = min(max(x, visible.minX + 8), visible.maxX - size.width - 8)
            if y < visible.minY + 8 { y = visible.minY + 8 }
            if y + size.height > visible.maxY - 4 { y = visible.maxY - 4 - size.height }
        }
        setPanelFrame(NSRect(x: x.rounded(), y: y.rounded(), width: size.width, height: size.height))
    }

    func showPanel(activate: Bool = true) {
        let restoredIcon = !statusItem.isVisible
        if restoredIcon {
            statusItem.isVisible = true
        }
        if panel.isVisible {
            // An explicit show request (the Obsidian command) only opens/focuses.
            panel.orderFrontRegardless()
            if activate {
                panel.makeKey()
                NSApp.activate(ignoringOtherApps: true)
            }
            return
        }

        layoutPanel()
        panel.alphaValue = 1
        // Put the panel on screen before asking macOS to activate the app. The
        // visual response should not wait for activation.
        panel.orderFrontRegardless()
        forceDisplay()
        model.panelVisible = true
        statusItem.button?.highlight(true)
        if !model.panelPinned {
            installMonitors()
            if restoredIcon {
                // Re-align once AppKit finishes placing the restored status item back into the menu bar.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
                    guard let self = self, self.panel.isVisible, !self.model.panelPinned else { return }
                    self.layoutPanel()
                }
            }
        }
        if activate {
            NSApp.activate(ignoringOtherApps: true)
            panel.makeKeyAndOrderFront(nil)
        }
    }

    func forceDisplay() {
        hosting.frame = container.bounds
        hosting.needsLayout = true
        hosting.layoutSubtreeIfNeeded()
        panel.displayIfNeeded()
    }

    func hidePanel() {
        guard panel.isVisible else { return }
        model.panelVisible = false
        removeMonitors()
        statusItem.button?.highlight(false)
        panel.orderOut(nil)
        panel.alphaValue = 1
    }

    func installMonitors() {
        removeMonitors()
        let global = NSEvent.addGlobalMonitorForEvents(
            matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        ) { [weak self] _ in
            DispatchQueue.main.async { self?.hidePanel() }
        }
        let local = NSEvent.addLocalMonitorForEvents(
            matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown, .keyDown]
        ) { [weak self] event in
            guard let self = self else { return event }
            if event.type == .keyDown {
                if event.keyCode == 53 {
                    self.hidePanel()
                    return nil
                }
                return event
            }
            let point = NSEvent.mouseLocation
            if let button = self.statusItem.button, let window = button.window {
                let rect = window.convertToScreen(button.convert(button.bounds, to: nil))
                if rect.contains(point) { return event }
            }
            if !self.panel.frame.contains(point) { self.hidePanel() }
            return event
        }
        monitors = [global, local].compactMap { $0 }
    }

    func removeMonitors() {
        for monitor in monitors {
            NSEvent.removeMonitor(monitor)
        }
        monitors.removeAll()
    }

    @objc func togglePanel() {
        if panel.isVisible {
            if !statusItem.isVisible {
                statusItem.isVisible = true
            }
            hidePanel()
        } else {
            showPanel()
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
