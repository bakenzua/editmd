import AppKit
import EditmdCore
import WebKit

/// The native half of the editor: a WKWebView running the bundled page, and
/// typed wrappers around the `window.editmd` API it exposes.
@MainActor
final class EditorBridge: NSObject {
    let webView: EditorWebView

    /// Called after every content change with whether it is unsaved: `false`
    /// once it matches the last load or save again, for example after
    /// undoing every edit.
    var onChange: ((Bool) -> Void)?
    /// Called with every link the page asks to open or WebKit tries to
    /// follow, with `editmd://file/` URLs turned back into file URLs.
    var onOpenLink: ((URL) -> Void)?
    /// Called when the user renames an agent in the legend.
    var onRenameAgent: ((_ id: String, _ name: String) -> Void)?
    /// Called when the page's web content process dies. The page reloads
    /// empty, and stays without a document until the owner loads one.
    var onCrash: (() -> Void)?

    /// The page's script is up and can take calls.
    private var ready = false
    /// A document has been sent to the page since it last started. Calls go
    /// to the page in order, so anything sent after this sees the document.
    private var loaded = false
    private var queued: [() -> Void] = []
    /// What relative paths resolve against.
    private var directory: URL?
    /// Whether this window has been allowed to load remote images.
    private(set) var remoteImagesAllowed = false

    static var webRoot: URL {
        Bundle.main.resourceURL!.appending(path: "web")
    }

    override init() {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(AssetSchemeHandler(webRoot: Self.webRoot), forURLScheme: AssetSchemeHandler.scheme)
        webView = EditorWebView(frame: .zero, configuration: config)
        super.init()
        webView.onDropFiles = { [weak self] files in self?.drop(files) }
        config.userContentController.add(WeakMessageHandler(self), name: "editmd")
        webView.navigationDelegate = self
        webView.allowsMagnification = true
        webView.setValue(false, forKey: "drawsBackground")
        Task { [weak self] in
            guard let self else { return }
            let controller = webView.configuration.userContentController
            await RemoteContentBlocker.install(on: controller)
            // Allowed while the rules compiled: take them back off.
            if remoteImagesAllowed { RemoteContentBlocker.uninstall(from: controller) }
            webView.load(URLRequest(url: AssetSchemeHandler.pageURL))
        }
    }

    // MARK: API

    /// Show `text`, resolving relative paths against `directory`.
    func load(_ text: String, directory: URL?) {
        self.directory = directory
        whenReady { [self] in
            loaded = true
            call("await editmd.load(text, base)", ["text": text, "base": baseArgument(directory)])
        }
    }

    func setDirectory(_ directory: URL?) {
        self.directory = directory
        whenReady { [self] in
            call("editmd.setBase(base)", ["base": baseArgument(directory)])
        }
    }

    /// The document as markdown, ready to write to disk. Fails while the
    /// page has no document, rather than hand back text that may be stale.
    func markdown() async throws -> String {
        guard loaded else { throw NotLoaded() }
        return try await webView.callAsyncJavaScript("return await editmd.getMarkdown()", contentWorld: .page) as? String ?? ""
    }

    /// Serialize the content even if it is unchanged (used for checks).
    func serialize() async throws -> String {
        try await webView.callAsyncJavaScript("return editmd.serialize()", contentWorld: .page) as? String ?? ""
    }

    /// The file now holds `text`, written by someone else (`author`, if an
    /// agent reported it): merge it in.
    func merge(_ text: String, author: AgentAuthor?) async throws {
        // Before the page has a document there are no edits to keep: just show `text`.
        guard loaded else { return load(text, directory: directory) }
        let authorArgument: Any = author.map { ["id": $0.id, "name": $0.name] } ?? NSNull()
        _ = try await webView.callAsyncJavaScript(
            "await editmd.merge(text, author)",
            arguments: ["text": text, "author": authorArgument],
            contentWorld: .page
        )
    }

    /// Show the agent with this id under `name`.
    func renameAgent(id: String, name: String) {
        whenReady { [self] in call("editmd.renameAgent(id, name)", ["id": id, "name": name]) }
    }

    func markSaved(_ text: String) {
        call("await editmd.markSaved(text)", ["text": text])
    }

    func run(_ command: String, _ argument: Any? = nil) {
        call("editmd.run(name, arg)", ["name": command, "arg": argument ?? NSNull()])
    }

    func selectedLink() async -> String? {
        try? await webView.callAsyncJavaScript("return editmd.selectedLink()", contentWorld: .page) as? String
    }

    /// Switch between the rendered and raw views. Returns true in source mode.
    func toggleSource() async -> Bool {
        (try? await webView.callAsyncJavaScript("return await editmd.toggleSource()", contentWorld: .page) as? Bool) ?? false
    }

    /// Undo or redo in whichever view is active.
    func history(_ direction: String) {
        call(
            "if (editmd.isSourceMode()) document.execCommand(dir); else editmd.run(dir);",
            ["dir": direction]
        )
    }

    func collapseSelection() async {
        _ = try? await webView.callAsyncJavaScript("editmd.collapseSelection()", contentWorld: .page)
    }

    func focus() {
        call("editmd.focus()")
    }

    /// Restyle the page with the current theme. One still starting up may
    /// have fetched the old theme already, so it reloads once it is ready.
    func reloadTheme() {
        whenReady { [self] in call("await editmd.reloadTheme()") }
    }

    /// Let this window load remote images, and show the ones it blocked
    /// without reloading the document.
    func allowRemoteImages() {
        remoteImagesAllowed = true
        RemoteContentBlocker.uninstall(from: webView.configuration.userContentController)
        whenReady { [self] in call("editmd.allowRemoteImages()") }
    }

    /// Files dropped on the window: images are linked where they landed,
    /// anything else opens as a linked file would.
    func drop(_ files: [URL]) {
        var images: [[String: String]] = []
        for file in files {
            if let link = ImageLink(file: file, directory: directory) {
                images.append(["src": link.source, "alt": link.alt])
            } else {
                onOpenLink?(file)
            }
        }
        if !images.isEmpty { call("editmd.insertImages(images)", ["images": images]) }
    }

    /// Load and wait until the page has rendered the document.
    func loadAndWait(_ text: String, directory: URL?) async throws {
        self.directory = directory
        // Check again on waking: the page may have crashed in between.
        while !ready {
            await withCheckedContinuation { continuation in whenReady { continuation.resume() } }
        }
        loaded = true
        _ = try await webView.callAsyncJavaScript(
            "await editmd.load(text, base)",
            arguments: ["text": text, "base": baseArgument(directory)],
            contentWorld: .page
        )
    }

    struct NotLoaded: LocalizedError {
        var errorDescription: String? { "The editor is still loading the document." }
    }

    // MARK: Plumbing

    private func baseArgument(_ directory: URL?) -> Any {
        AssetSchemeHandler.baseURL(for: directory) ?? NSNull()
    }

    private func whenReady(_ action: @escaping () -> Void) {
        if ready { action() } else { queued.append(action) }
    }

    private func call(_ body: String, _ arguments: [String: Any] = [:]) {
        webView.callAsyncJavaScript(body, arguments: arguments, in: nil, in: .page) { result in
            if case .failure(let error) = result {
                NSLog("editmd: script failed: %@ (%@)", String(describing: error), body)
            }
        }
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "ready":
            ready = true
            let actions = queued
            queued = []
            actions.forEach { $0() }
        case "changed":
            onChange?(body["dirty"] as? Bool ?? false)
        case "renameAgent":
            if let id = body["id"] as? String, let name = body["name"] as? String { onRenameAgent?(id, name) }
        case "openLink":
            if let href = body["href"] as? String, let url = URL(string: href) { openLink(url) }
        default:
            break
        }
    }

    private func openLink(_ url: URL) {
        onOpenLink?(AssetSchemeHandler.fileURL(for: url) ?? url)
    }
}

extension EditorBridge: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
        // The page never navigates. Anything else, such as a file dropped on
        // the window or a link WebKit follows itself, opens outside it.
        guard let url = action.request.url, url != AssetSchemeHandler.pageURL else {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        openLink(url)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // Start the page again, so the window stays usable. Its content went
        // with the process; the owner knows what the file holds and loads it.
        ready = false
        loaded = false
        webView.load(URLRequest(url: AssetSchemeHandler.pageURL))
        if remoteImagesAllowed { allowRemoteImages() }
        onCrash?()
    }
}

/// WKUserContentController retains its handlers; this breaks the cycle.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: EditorBridge?

    init(_ target: EditorBridge) {
        self.target = target
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated { target?.receive(message) }
    }
}
