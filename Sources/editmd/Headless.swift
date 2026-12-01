import AppKit
import EditmdCore
import WebKit

/// Runs the editor page offscreen for scripted checks:
///
///     editmd --roundtrip FILE         print what Save would write if untouched
///     editmd --normalize FILE         print FILE re-serialized from the editor
///     editmd --snapshot FILE OUT.png [--dark] [--width N] [--theme ID]
///                                     render FILE as the window would show it,
///                                     in the default theme or the one with ID
///     editmd --selftest FILE          edit and save FILE through the app (see SelfTest)
@MainActor
final class Headless: NSObject, NSApplicationDelegate {
    enum Task {
        case roundtrip(URL)
        case normalize(URL)
        case snapshot(URL, out: URL, dark: Bool, width: CGFloat, theme: String?)
        case selftest(URL)

        init?(_ arguments: [String]) {
            switch arguments.first {
            case "--roundtrip" where arguments.count == 2:
                self = .roundtrip(URL(filePath: arguments[1]))
            case "--normalize" where arguments.count == 2:
                self = .normalize(URL(filePath: arguments[1]))
            case "--selftest" where arguments.count == 2:
                self = .selftest(URL(filePath: arguments[1]))
            case "--snapshot" where arguments.count >= 3:
                let rest = arguments.dropFirst(3)
                func value(_ option: String) -> String? {
                    rest.firstIndex(of: option).flatMap { rest.index(after: $0) < rest.endIndex ? rest[rest.index(after: $0)] : nil }
                }
                self = .snapshot(
                    URL(filePath: arguments[1]),
                    out: URL(filePath: arguments[2]),
                    dark: rest.contains("--dark"),
                    width: CGFloat(value("--width").flatMap(Double.init) ?? 860),
                    theme: value("--theme")
                )
            default:
                return nil
            }
        }

        var input: URL {
            switch self {
            case .roundtrip(let url), .normalize(let url), .snapshot(let url, _, _, _, _), .selftest(let url): url
            }
        }
    }

    private let task: Task
    private let bridge = EditorBridge()
    private var window: NSWindow?

    /// A `--theme` that names no theme.
    private var unknownTheme: String?

    init(_ task: Task) {
        self.task = task
        super.init()
        // Here rather than in `perform`, so the page's first load has it.
        if case .snapshot(_, _, _, _, let id?) = task {
            if let theme = ThemeStore.shared.theme(id: id) {
                ThemeStore.shared.select(theme, remember: false)
            } else {
                unknownTheme = id
            }
        }
    }

    /// AppKit reads `-key value` pairs from argv as defaults and treats a
    /// leftover path (the snapshot's output) as a file to open; launching
    /// stalls until that request is answered.
    func application(_ sender: NSApplication, openFiles filenames: [String]) {
        sender.reply(toOpenOrPrint: .success)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        _Concurrency.Task {
            do {
                try await perform()
                exit(0)
            } catch {
                FileHandle.standardError.write(Data("editmd: \(error)\n".utf8))
                exit(1)
            }
        }
    }

    private func perform() async throws {
        if let unknownTheme {
            let ids = ThemeStore.shared.themes().builtIn.map(\.id).joined(separator: ", ")
            throw UsageError(description: "no theme \"\(unknownTheme)\" (built in: \(ids))")
        }
        if case .selftest(let url) = task {
            var test = SelfTest(url: url)
            if try await !test.run() { exit(1) }
            return
        }
        let file = try TextFile(data: Data(contentsOf: task.input))
        let directory = task.input.deletingLastPathComponent()
        let width: CGFloat
        if case .snapshot(_, _, let dark, let w, _) = task {
            width = w
            // A theme with one palette keeps its own appearance, as windows do.
            bridge.webView.appearance = ThemeStore.shared.current.nsAppearance ?? NSAppearance(named: dark ? .darkAqua : .aqua)
        } else {
            width = 860
        }
        // WebKit only lays out and paints inside a window, so use one offscreen.
        let window = NSWindow(
            contentRect: NSRect(x: -10_000, y: -10_000, width: width, height: 900),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.contentView = bridge.webView
        window.orderBack(nil)
        self.window = window

        try await bridge.loadAndWait(file.text, directory: directory)

        switch task {
        case .roundtrip:
            FileHandle.standardOutput.write(file.replacingText(try await bridge.markdown()).data)
        case .normalize:
            print(try await bridge.serialize(), terminator: "")
        case .snapshot(_, let out, _, _, _):
            try await snapshot(to: out, width: width)
        case .selftest:
            break  // handled above
        }
    }

    private func snapshot(to out: URL, width: CGFloat) async throws {
        let webView = bridge.webView
        // Let images decode and layout settle, then fit the page to its content.
        _ = try await webView.callAsyncJavaScript(
            "await editmd.settled(); await Promise.all([...document.images].map(i => i.decode().catch(() => {}))); await new Promise(r => setTimeout(r, 100))",
            contentWorld: .page
        )
        let height = try await webView.callAsyncJavaScript(
            "return document.getElementById('editor').scrollHeight",
            contentWorld: .page
        ) as? Double ?? 900
        window?.setContentSize(NSSize(width: width, height: min(max(height, 300), 8000)))
        try await _Concurrency.Task.sleep(for: .milliseconds(200))
        let image = try await webView.takeSnapshot(configuration: nil)
        guard let tiff = image.tiffRepresentation,
              let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
        else { throw CocoaError(.fileWriteUnknown) }
        try png.write(to: out)
        print(out.path)
    }
}

/// A command-line mistake, printed as is.
private struct UsageError: Error, CustomStringConvertible {
    let description: String
}
