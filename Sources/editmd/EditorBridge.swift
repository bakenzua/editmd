import AppKit
import WebKit

/// The native half of the editor: a WKWebView running the bundled page, and
/// typed wrappers around the `window.editmd` API it exposes.
@MainActor
final class EditorBridge: NSObject {
    let webView: WKWebView

    /// Called after every content change with whether it is unsaved: `false`
    /// once it matches the last load or save again, for example after
    /// undoing every edit.
    var onChange: ((Bool) -> Void)?
    var onOpenLink: ((URL) -> Void)?
    var onOpenFile: ((URL) -> Void)?

    private var ready = false
    private var queued: [() -> Void] = []
    private var lastLoad: (text: String, directory: URL?)?

    static var webRoot: URL {
        Bundle.main.resourceURL!.appending(path: "web")
    }

    override init() {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(AssetSchemeHandler(webRoot: Self.webRoot), forURLScheme: AssetSchemeHandler.scheme)
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(WeakMessageHandler(self), name: "editmd")
        webView.navigationDelegate = self
        webView.allowsMagnification = true
        webView.setValue(false, forKey: "drawsBackground")
        webView.load(URLRequest(url: AssetSchemeHandler.pageURL))
    }

    // MARK: API

    /// Show `text`, resolving relative paths against `directory`.
    func load(_ text: String, directory: URL?) {
        lastLoad = (text, directory)
        whenReady { [self] in
            call("await editmd.load(text, base)", ["text": text, "base": baseArgument(directory)])
        }
    }

    func setDirectory(_ directory: URL?) {
        whenReady { [self] in
            call("editmd.setBase(base)", ["base": baseArgument(directory)])
        }
    }

    /// The document as markdown, ready to write to disk.
    func markdown() async throws -> String {
        guard ready else { return lastLoad?.text ?? "" }
        return try await webView.callAsyncJavaScript("return await editmd.getMarkdown()", contentWorld: .page) as? String ?? ""
    }

    /// Serialize the content even if it is unchanged (used for checks).
    func serialize() async throws -> String {
        try await webView.callAsyncJavaScript("return editmd.serialize()", contentWorld: .page) as? String ?? ""
    }

    /// The file now holds `text`, written by someone else: merge it in.
    func merge(_ text: String) async throws {
        // Before the page is up there are no edits to keep: just show `text`.
        guard ready else { return load(text, directory: lastLoad?.directory) }
        _ = try await webView.callAsyncJavaScript("await editmd.merge(text)", arguments: ["text": text], contentWorld: .page)
        lastLoad = lastLoad.map { (text, $0.directory) }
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

    /// Load and wait until the page has rendered the document.
    func loadAndWait(_ text: String, directory: URL?) async throws {
        lastLoad = (text, directory)
        await withCheckedContinuation { continuation in whenReady { continuation.resume() } }
        _ = try await webView.callAsyncJavaScript(
            "await editmd.load(text, base)",
            arguments: ["text": text, "base": baseArgument(directory)],
            contentWorld: .page
        )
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
        case "openLink":
            if let href = body["href"] as? String, let url = URL(string: href) { openLink(url) }
        default:
            break
        }
    }

    private func openLink(_ url: URL) {
        if let file = AssetSchemeHandler.fileURL(for: url) {
            onOpenFile?(file)
        } else {
            onOpenLink?(url)
        }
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
        if url.isFileURL { onOpenFile?(url) } else { openLink(url) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // Reload what we last gave the page; the window stays usable.
        ready = false
        webView.load(URLRequest(url: AssetSchemeHandler.pageURL))
        if let lastLoad { load(lastLoad.text, directory: lastLoad.directory) }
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
