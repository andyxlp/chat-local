import AppKit
import Foundation
import OSLog

@MainActor
final class ChatLocal: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let launchTime = ProcessInfo.processInfo.systemUptime
    private let logger = Logger(subsystem: "local.chatlocal.candidate", category: "startup")
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 560),
        styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private var child: Process?
    private var writer: FileHandle?
    private var reader: FileHandle?
    private var response = Data()
    private var timer: Timer?
    private var busy: String?
    private var queued: (String, [String: Any])?
    private var lastPoll: TimeInterval = 0
    private var state: [String: Any] = [:]
    private var requestRows: [[String: Any]] = []
    private var terminating = false

    private let status = NSTextField(wrappingLabelWithString: "Starting local controls…")
    private let folder = NSTextField(wrappingLabelWithString: "No folder selected")
    private let guide = NSTextField(wrappingLabelWithString: "")
    private let feedback = NSTextField(wrappingLabelWithString: "")
    private let details = NSTextField(wrappingLabelWithString: "")
    private let pairing = NSPopUpButton(frame: .zero, pullsDown: false)
    private lazy var picker = button("Choose Folder…", #selector(pickFolder))
    private lazy var fixture = button("Create Test Folder…", #selector(createFixture))
    private lazy var readiness = button("Check Connection Readiness", #selector(checkReadiness))
    private lazy var demo = button("Start Local Rehearsal", #selector(startDemo))
    private lazy var hosted = button("Start ChatGPT Connection…", #selector(startHosted))
    private lazy var approve = button("Approve Matching Request", #selector(approvePairing))
    private lazy var deny = button("Deny", #selector(denyPairing))
    private lazy var pauseButton = button("Pause", #selector(pause))
    private lazy var resumeButton = button("Resume", #selector(resume))
    private lazy var revokeButton = button("Revoke Access", #selector(revoke))
    private lazy var stopButton = button("Stop", #selector(stop))
    private lazy var testPrompt = button("Copy Test Prompt", #selector(copyTestPrompt))
    private lazy var copyEndpoint = button("Copy Server URL", #selector(copyURL))
    private lazy var copyID = button("Copy Client ID", #selector(copyClientID))
    private lazy var copyCredential = button("Copy Client Secret", #selector(copySecret))
    private lazy var chatGPT = button("Open ChatGPT", #selector(openChatGPT))
    private lazy var pauseItem = menuItem("Pause", #selector(pause))
    private lazy var resumeItem = menuItem("Resume", #selector(resume))

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.title = "ChatLocal"
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        let title = NSTextField(labelWithString: "ChatLocal")
        title.font = .systemFont(ofSize: 25, weight: .semibold)
        status.font = .systemFont(ofSize: 14, weight: .semibold)
        folder.textColor = .secondaryLabelColor
        guide.textColor = .secondaryLabelColor
        feedback.textColor = .systemOrange
        details.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        pairing.target = self
        pairing.action = #selector(selectPairing)
        pairing.setAccessibilityLabel("Pending pairing requests")
        let stack = NSStackView(views: [title, status, folder, row(picker, fixture, readiness),
            row(demo, hosted), guide, row(copyEndpoint, copyID, copyCredential),
            row(chatGPT, testPrompt), pairing, details, row(approve, deny),
            row(pauseButton, resumeButton, revokeButton, stopButton),
            row(button("Close to Menu Bar", #selector(hideWindow)), button("Quit", #selector(quit))), feedback])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        let view = NSView()
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 26),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -26),
            stack.topAnchor.constraint(equalTo: view.topAnchor, constant: 22),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: view.bottomAnchor, constant: -20),
        ])
        for label in [status, folder, guide, feedback, details] {
            label.preferredMaxLayoutWidth = 538
            label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        }
        window.contentView = view
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.addItem(menuItem("Open ChatLocal", #selector(showWindow)))
        menu.addItem(pauseItem)
        menu.addItem(resumeItem)
        menu.addItem(.separator())
        menu.addItem(menuItem("Quit ChatLocal", #selector(quit)))
        item.button?.title = "ChatLocal"
        item.button?.setAccessibilityLabel("ChatLocal menu")
        item.menu = menu
        update()
        showWindow()
        launch()
    }

    private func row(_ views: NSView...) -> NSStackView {
        let stack = NSStackView(views: views)
        stack.orientation = .horizontal
        stack.spacing = 9
        return stack
    }

    private func button(_ title: String, _ action: Selector) -> NSButton {
        NSButton(title: title, target: self, action: action)
    }

    private func menuItem(_ title: String, _ action: Selector) -> NSMenuItem {
        let menuItem = NSMenuItem(title: title, action: action, keyEquivalent: "")
        menuItem.target = self
        return menuItem
    }

    private func launch() {
        do {
            let resource = Bundle.main.resourceURL!
            let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                appropriateFor: nil, create: true).appendingPathComponent("ChatLocal Candidate")
            let inPipe = Pipe()
            let outPipe = Pipe()
            let core = Process()
            core.executableURL = resource.appendingPathComponent("runtime/node")
            core.arguments = [resource.appendingPathComponent("desktop/macos/bridge.mjs").path, support.path]
            core.currentDirectoryURL = resource
            // Do not inherit shell configuration or runtime injection variables.
            core.environment = ["PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8", "HOME": NSHomeDirectory()]
            core.standardInput = inPipe
            core.standardOutput = outPipe
            core.standardError = FileHandle.nullDevice
            writer = inPipe.fileHandleForWriting
            reader = outPipe.fileHandleForReading
            reader?.readabilityHandler = { [weak self] pipe in
                let data = pipe.availableData
                if data.isEmpty { pipe.readabilityHandler = nil }
                Task { @MainActor in self?.receive(data) }
            }
            core.terminationHandler = { [weak self] _ in
                Task { @MainActor in self?.exited() }
            }
            child = core
            try core.run()
        } catch {
            child = nil
            status.stringValue = "Local service unavailable"
            feedback.stringValue = "Open a complete ChatLocal app bundle."
            update()
        }
    }

    private func receive(_ data: Data) {
        response.append(data)
        if response.count > 256 * 1024 {
            reader?.readabilityHandler = nil
            child?.terminate()
            return
        }
        while let newline = response.firstIndex(of: 10) {
            let line = Data(response.prefix(upTo: newline))
            response.removeSubrange(...newline)
            guard let message = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] else { continue }
            if message["ready"] as? Bool == true {
                let ms = Int((ProcessInfo.processInfo.systemUptime - launchTime) * 1000)
                logger.notice("Local controls ready after \(ms, privacy: .public) ms")
                timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                    Task { @MainActor in self?.poll() }
                }
                send("status")
                continue
            }
            let finished = busy
            busy = nil
            if let error = message["error"] as? String {
                feedback.textColor = .systemOrange
                feedback.stringValue = error
            }
            if let result = message["result"] as? [String: Any] {
                if let secret = result["secret"] as? String {
                    copy(secret, temporary: true)
                    feedback.stringValue = "Paste the secret into ChatGPT. Clipboard clears in 60 seconds."
                } else {
                    if finished == "status", queued == nil,
                        NSDictionary(dictionary: state).isEqual(to: result) { continue }
                    state = result
                    update()
                    if finished == "fixture" { pickFolder() }
                    if let readiness = result["readiness"] as? String {
                        feedback.textColor = .secondaryLabelColor
                        feedback.stringValue = readiness
                    }
                }
            }
            update()
            if let next = queued { queued = nil; send(next.0, next.1) }
        }
    }

    private func exited() {
        reader?.readabilityHandler = nil
        timer?.invalidate()
        child = nil
        writer = nil
        busy = nil
        state = [:]
        update()
        if terminating { NSApp.reply(toApplicationShouldTerminate: true) }
        else { feedback.stringValue = "Local service stopped. Quit ChatLocal, then open it again." }
    }

    private func poll() {
        guard busy == nil, !terminating else { return }
        let now = ProcessInfo.processInfo.systemUptime
        let interval: TimeInterval = window.isVisible ? 1 : 4
        guard now - lastPoll >= interval else { return }
        lastPoll = now
        send("status")
    }

    private func send(_ action: String, _ data: [String: Any] = [:]) {
        if busy == "status" && action != "status" { queued = (action,data); return }
        guard busy == nil, let writer, child?.isRunning == true else { return }
        var message = data
        message["id"] = UUID().uuidString
        message["action"] = action
        guard var bytes = try? JSONSerialization.data(withJSONObject: message) else { return }
        busy = action
        if action != "status" { feedback.stringValue = "" }
        bytes.append(10)
        do { try writer.write(contentsOf: bytes) }
        catch { exited() }
        if action != "status" { update() }
    }

    private func update() {
        let selected = state["workspace"] as? String
        let ready = state["ready"] as? Bool == true
        let paused = state["paused"] as? Bool == true
        let verified = state["verified"] as? Bool == true
        let hostedRead = state["hostedReadObserved"] as? Bool == true
        let granted = state["granted"] as? Bool == true
        let isDemo = state["test"] as? Bool == true
        let endpoint = state["endpoint"] as? String
        let phase = state["phase"] as? String ?? ""
        let interactive = child?.isRunning == true && (busy == nil || busy == "status")
        folder.stringValue = selected ?? "No folder selected"
        if busy == "hosted" { status.stringValue = "Checking Tailscale and HTTPS…" }
        else if busy == "readiness" { status.stringValue = "Checking Tailscale readiness…" }
        else if paused { status.stringValue = "Paused • Remote access off" }
        else if verified { status.stringValue = "Verified sample.txt • Local rehearsal" }
        else if hostedRead { status.stringValue = "Hosted read observed • Check returned text in ChatGPT" }
        else if ready {
            let labels = ["waiting": "Waiting for pairing", "completing": "Completing pairing",
                "completed": granted ? "Pairing completed • Waiting for test read" : "Waiting for authorization",
                "denied": "Pairing denied",
                "expired": "Pairing expired", "failed": "Test read failed"]
            status.stringValue = granted && phase == "waiting" && (state["pending"] as? [[String: Any]])?.isEmpty == true
                ? "Authorized for this folder • Review access" : labels[phase] ?? "Ready • Review access"
        } else { status.stringValue = "Off • No folder access" }
        if isDemo {
            guide.stringValue = "Local rehearsal. Approve the synthetic request here. ChatLocal will read sample.txt through MCP."
        } else if let endpoint {
            let callback = state["callback"] as? String ?? ""
            guide.stringValue = """
            In ChatGPT Settings → Apps → Create, choose Server URL and OAuth. Use the server URL below.
            In Advanced OAuth settings choose User-Defined OAuth Client, paste the ID and secret, set client_secret_post and base scope workspace. Verify the callback matches \(callback).
            Create or connect the plugin. Match the browser request here, approve once, then click Continue in the browser.
            \(endpoint)
            """
        } else {
            guide.stringValue = "Choose a folder to share in Review. For a disposable test, create and select ChatLocal’s test folder. The local rehearsal needs no Tailscale or ChatGPT sign-in."
        }
        if let note = state["note"] as? String, !note.isEmpty { guide.stringValue += "\n" + note }
        picker.isEnabled = interactive && !ready
        fixture.isEnabled = interactive && !ready
        readiness.isEnabled = interactive && !ready
        hosted.isEnabled = interactive && !ready && selected != nil
        demo.isEnabled = interactive && !ready && selected != nil && selected == state["fixture"] as? String
        pauseButton.isEnabled = interactive && ready && !paused
        resumeButton.isEnabled = interactive && ready && paused
        stopButton.isEnabled = interactive && ready
        revokeButton.isEnabled = interactive && (state["granted"] as? Bool == true)
        pauseItem.isEnabled = pauseButton.isEnabled
        resumeItem.isEnabled = resumeButton.isEnabled
        for element in [copyEndpoint, copyID, copyCredential, chatGPT] { element.isHidden = endpoint == nil }
        testPrompt.isHidden = endpoint == nil || selected != state["fixture"] as? String
        let previous = pairing.indexOfSelectedItem >= 0 && pairing.indexOfSelectedItem < requestRows.count
            ? requestRows[pairing.indexOfSelectedItem]["id"] as? String : nil
        requestRows = state["pending"] as? [[String: Any]] ?? []
        pairing.removeAllItems()
        for candidate in requestRows {
            let identifier = candidate["id"] as? String ?? ""
            pairing.addItem(withTitle: "Request " + String(identifier.suffix(8)))
        }
        if !requestRows.isEmpty {
            pairing.selectItem(at: requestRows.firstIndex(where: { $0["id"] as? String == previous }) ?? 0)
        }
        pairing.isHidden = requestRows.count < 2
        details.isHidden = requestRows.isEmpty
        approve.isHidden = requestRows.isEmpty
        deny.isHidden = requestRows.isEmpty
        approve.isEnabled = interactive && !paused
        deny.isEnabled = approve.isEnabled
        selectPairing()
        item.button?.title = paused ? "ChatLocal · Paused" : ready ? "ChatLocal · Review" : "ChatLocal"
    }

    @objc private func showWindow() {
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }
    @objc private func pickFolder() {
        let picker = NSOpenPanel()
        picker.canChooseFiles = false
        picker.canChooseDirectories = true
        picker.allowsMultipleSelection = false
        picker.prompt = "Select Folder"
        if let test = state["fixture"] as? String { picker.directoryURL = URL(fileURLWithPath: test) }
        picker.beginSheetModal(for: window) { [weak self] result in
            if result == .OK, let path = picker.url?.path { self?.send("folder", ["path": path]) }
        }
    }
    @objc private func createFixture() { send("fixture") }
    @objc private func checkReadiness() { send("readiness") }
    @objc private func startDemo() { send("demo") }
    @objc private func startHosted() {
        let alert = NSAlert()
        alert.messageText = "Open a public HTTPS route?"
        alert.informativeText = "Tailscale Funnel makes the connector URL reachable from the internet. ChatLocal requires OAuth and local Review approval before file access."
        alert.addButton(withTitle: "Start Review Connection")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { [weak self] result in
            if result == .alertFirstButtonReturn { self?.send("hosted") }
        }
    }
    @objc private func selectPairing() {
        if requestRows.indices.contains(pairing.indexOfSelectedItem) {
            let request = requestRows[pairing.indexOfSelectedItem]
            details.stringValue = "Client: \(request["clientId"] ?? "")  •  \(request["redirectOrigin"] ?? "")\nRequest: \(request["id"] ?? "")\nMatching code: \(request["code"] ?? "")"
        } else { details.stringValue = "" }
    }
    private func decide(_ action: String) {
        let index = pairing.indexOfSelectedItem
        guard requestRows.indices.contains(index), let id = requestRows[index]["id"] as? String,
              let code = requestRows[index]["code"] as? String else { return }
        send(action, ["request": id, "code": code])
    }
    @objc private func approvePairing() { decide("approve") }
    @objc private func denyPairing() { decide("deny") }
    @objc private func pause() { send("pause") }
    @objc private func resume() { send("resume") }
    @objc private func stop() { send("stop") }
    @objc private func revoke() { send("revoke") }
    @objc private func hideWindow() { window.close() }
    func windowWillClose(_ notification: Notification) {
        logger.notice("Window closed. Child running: \(self.child?.isRunning == true, privacy: .public)")
    }
    @objc private func openChatGPT() { NSWorkspace.shared.open(URL(string: "https://chatgpt.com/")!) }
    @objc private func copyURL() { if let url = state["endpoint"] as? String { copy(url) } }
    @objc private func copyClientID() { if let id = state["clientId"] as? String { copy(id) } }
    @objc private func copySecret() { send("secret") }
    @objc private func copyTestPrompt() {
        copy("Use my ChatLocal plugin to read sample.txt. Report its contents and use no other tools.")
    }
    private func copy(_ string: String, temporary: Bool = false) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(string, forType: .string)
        if temporary {
            let generation = pasteboard.changeCount
            DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
                if NSPasteboard.general.changeCount == generation { NSPasteboard.general.clearContents() }
            }
        }
    }
    @objc private func quit() { NSApp.terminate(nil) }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow()
        return true
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard child?.isRunning == true else { return .terminateNow }
        if !terminating {
            terminating = true
            timer?.invalidate()
            // Closing the parent pipe stops the daemon even if a setup command is active.
            try? writer?.close()
        }
        return .terminateLater
    }
}

@main
struct ChatLocalMain {
    @MainActor static func main() {
        let application = NSApplication.shared
        let controller = ChatLocal()
        application.delegate = controller
        application.setActivationPolicy(.accessory)
        application.run()
    }
}
