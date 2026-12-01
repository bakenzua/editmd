import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the `editmd:` URL scheme to the editor page.
///
/// - `editmd://app/<path>` is the bundled editor (HTML, JS, CSS).
/// - `editmd://app/theme.css` is made from the current theme (`ThemeStore`).
/// - `editmd://file/<absolute path>` is a local file, so that images and links
///   relative to the document resolve against the document's own folder.
final class AssetSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "editmd"
    static let pageURL = URL(string: "editmd://app/index.html")!

    /// The base URL for a document stored in `directory`.
    static func baseURL(for directory: URL?) -> String? {
        guard let directory else { return nil }
        var components = URLComponents()
        components.scheme = scheme
        components.host = "file"
        let path = directory.standardizedFileURL.path(percentEncoded: false)
        components.path = path.hasSuffix("/") ? path : path + "/"
        return components.url?.absoluteString
    }

    /// Maps an `editmd://file/...` URL back to the file it stands for.
    static func fileURL(for url: URL) -> URL? {
        guard url.scheme == scheme, url.host() == "file" else { return nil }
        return URL(filePath: url.path(percentEncoded: false))
    }

    private let webRoot: URL

    init(webRoot: URL) {
        self.webRoot = webRoot
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        if url.host() == "app", url.path(percentEncoded: false) == "/theme.css" {
            // WebKit calls scheme handlers on the main thread.
            let css = MainActor.assumeIsolated { ThemeStore.shared.css }
            respond(task, url: url, data: Data(css.utf8), mime: "text/css", headers: ["Cache-Control": "no-store"])
            return
        }
        guard let file = resolve(url) else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        do {
            let data = try Data(contentsOf: file)
            let mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            respond(task, url: url, data: data, mime: mime)
        } catch {
            task.didFailWithError(URLError(.fileDoesNotExist))
        }
    }

    private func respond(_ task: any WKURLSchemeTask, url: URL, data: Data, mime: String, headers: [String: String] = [:]) {
        let response = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": mime, "Content-Length": String(data.count)].merging(headers) { $1 }
        )!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}

    private func resolve(_ url: URL) -> URL? {
        switch url.host() {
        case "app":
            let file = webRoot.appending(path: url.path(percentEncoded: false)).standardizedFileURL
            return file.path.hasPrefix(webRoot.standardizedFileURL.path) ? file : nil
        case "file":
            return Self.fileURL(for: url)
        default:
            return nil
        }
    }
}
