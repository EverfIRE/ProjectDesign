import Cocoa
import UniformTypeIdentifiers
import WebKit

// A browser File has no access to the Skeleton, textures or other packages
// beside a mesh. Only accept paths supplied by AppKit for a real file drop.
final class PreviewView: WKWebView {
    var openAsset: ((String) -> Void)?

    private func asset(_ drag: NSDraggingInfo) -> URL? {
        let files = drag.draggingPasteboard.readObjects(forClasses: [NSURL.self],
                                                        options: [.urlReadingFileURLsOnly: true]) as? [URL]
        return files?.first { $0.pathExtension.lowercased() == "uasset" }
    }

    override func draggingEntered(_ drag: NSDraggingInfo) -> NSDragOperation {
        asset(drag) == nil ? super.draggingEntered(drag) : .copy
    }

    override func draggingUpdated(_ drag: NSDraggingInfo) -> NSDragOperation {
        asset(drag) == nil ? super.draggingUpdated(drag) : .copy
    }

    override func performDragOperation(_ drag: NSDraggingInfo) -> Bool {
        guard let url = asset(drag) else { return super.performDragOperation(drag) }
        openAsset?(url.path)
        return true
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var window: NSWindow?
    private var webView: PreviewView?
    private var server: Process?
    private var previewURL: URL?
    private var selectedPath: String?
    private var lastOpenedAt = Date.distantPast

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        makeMenu()
        makeWindow()
        // Launch Services can deliver the document before didFinishLaunching.
        // Start exactly once, giving that request priority over the sample.
        let argument = CommandLine.arguments.dropFirst().first { !$0.hasPrefix("-") }
        startServer(path: selectedPath ?? argument)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if let url = urls.first(where: { $0.isFileURL }) { openPath(url.path) }
    }

    func application(_ application: NSApplication, openFiles filenames: [String]) {
        guard let path = filenames.first else {
            application.reply(toOpenOrPrint: .failure)
            return
        }
        openPath(path)
        application.reply(toOpenOrPrint: .success)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { stopServer() }
    func windowWillClose(_ notification: Notification) { stopServer() }

    private func makeMenu() {
        let bar = NSMenu()
        let app = NSMenu()
        app.addItem(withTitle: "退出 Forma 3D", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        bar.addItem(withTitle: "Forma 3D", action: nil, keyEquivalent: "").submenu = app
        let file = NSMenu(title: "文件")
        file.addItem(withTitle: "打开模型…", action: #selector(chooseModel), keyEquivalent: "o").target = self
        file.addItem(withTitle: "重新加载", action: #selector(reloadModel), keyEquivalent: "r").target = self
        file.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        bar.addItem(withTitle: file.title, action: nil, keyEquivalent: "").submenu = file
        NSApp.mainMenu = bar
    }

    @objc private func chooseModel() {
        guard let window, window.attachedSheet == nil else { return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        if let types = Bundle.main.object(forInfoDictionaryKey: "CFBundleDocumentTypes") as? [[String: Any]] {
            panel.allowedContentTypes = types.flatMap { $0["CFBundleTypeExtensions"] as? [String] ?? [] }
                .compactMap { UTType(filenameExtension: $0) }
        }
        panel.beginSheetModal(for: window) { [weak self] response in
            if response == .OK, let path = panel.url?.path { self?.openPath(path) }
        }
    }

    @objc private func reloadModel() {
        if let path = selectedPath { startServer(path: path, refresh: true) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let url = previewURL, message.frameInfo.request.url == url,
              let action = message.body as? String else { return }
        if action == "open" { chooseModel() }
        if action == "refresh" { reloadModel() }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(previewURL != nil && navigationAction.request.url == previewURL ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if webView.url == previewURL { webView.isHidden = false }
    }

    private func makeWindow() {
        let configuration = WKWebViewConfiguration()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.userContentController.add(self, name: "forma")
        let view = PreviewView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.openAsset = { [weak self] path in self?.openPath(path) }
        view.setValue(false, forKey: "drawsBackground")
        webView = view

        let frame = NSRect(x: 0, y: 0, width: 1360, height: 880)
        let created = NSWindow(contentRect: frame,
                               styleMask: [.titled, .closable, .miniaturizable, .resizable],
                               backing: .buffered, defer: false)
        created.minSize = NSSize(width: 860, height: 620)
        created.contentView = view
        created.delegate = self
        created.center()
        window = created
        created.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func startServer(path: String?, refresh: Bool = false) {
        stopServer()
        selectedPath = path
        window?.title = path.map { URL(fileURLWithPath: $0).lastPathComponent + " — Forma 3D" } ?? "Forma 3D"
        webView?.isHidden = true
        guard let core = Bundle.main.path(forResource: "Forma3D", ofType: nil) else {
            showError("找不到 Forma3D 核心程序。请重新安装 macOS 应用包。")
            return
        }
        let child = Process()
        child.executableURL = URL(fileURLWithPath: core)
        child.arguments = path.map { [$0] } ?? []
        var environment = ProcessInfo.processInfo.environment
        environment["FORMA_NATIVE_HOST"] = "1"
        environment["FORMA_REFRESH"] = refresh ? "1" : "0"
        child.environment = environment
        let pipe = Pipe()
        child.standardOutput = pipe
        child.standardError = FileHandle.nullDevice
        server = child
        do {
            try child.run()
        } catch {
            showError("无法启动本地预览服务，" + error.localizedDescription)
            return
        }
        // The core writes one line. Discard a delayed response if a second
        // document has already replaced this process.
        DispatchQueue.global(qos: .userInitiated).async {
            var data = Data()
            let handle = pipe.fileHandleForReading
            while !data.contains(10) && data.count < 16384 {
                let chunk = handle.availableData
                if chunk.isEmpty { break }
                data.append(chunk)
            }
            let line = String(decoding: data.prefix { $0 != 10 }, as: UTF8.self)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.server === child else { return }
                let prefix = "FORMA_URL="
                guard line.hasPrefix(prefix), let url = URL(string: String(line.dropFirst(prefix.count))),
                      url.scheme == "http", url.host == "127.0.0.1", url.port != nil else {
                    let errorPrefix = "FORMA_ERROR="
                    self.showError(line.hasPrefix(errorPrefix) ? String(line.dropFirst(errorPrefix.count)) : "无法启动本地预览服务。")
                    return
                }
                self.previewURL = url
                self.webView?.load(URLRequest(url: url))
            }
        }
    }

    private func openPath(_ path: String) {
        guard let window else { selectedPath = path; return }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if path == selectedPath && Date().timeIntervalSince(lastOpenedAt) < 0.5 { return }
        lastOpenedAt = Date()
        startServer(path: path)
    }

    private func stopServer() {
        previewURL = nil
        webView?.stopLoading()
        if let server, server.isRunning { server.terminate() }
        server = nil
    }

    private func showError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Forma 3D"
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.addButton(withTitle: "确定")
        alert.runModal()
    }
}

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.run()
