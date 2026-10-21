import AppKit
import WebKit

/// `editmd --selftest FILE`: opens FILE through NSDocumentController like the
/// app does, edits it through the page the way typing would, and checks the
/// document state and what lands on disk at each step. FILE is overwritten.
@MainActor
struct SelfTest {
    let url: URL
    private var failures = 0

    init(url: URL) {
        self.url = url
    }

    mutating func run() async throws -> Bool {
        let original = try Data(contentsOf: url)
        let document = try await NSDocumentController.shared.openDocument(withContentsOf: url, display: false).0 as! Document
        document.makeWindowControllers()
        let editor = document.windowControllers.first as! EditorWindowController
        let page = editor.bridge.webView
        try await until("editor rendered") { try await js(page, "return !!document.querySelector('.ProseMirror h1')") as? Bool == true }

        check(!document.isDocumentEdited, "a freshly opened document is clean")

        try await save(document)
        check(try Data(contentsOf: url) == original, "saving an untouched document leaves the bytes alone")

        try await js(page, """
            const text = document.querySelector('.ProseMirror h1').firstChild;
            document.querySelector('.ProseMirror').focus();
            getSelection().setBaseAndExtent(text, 0, text, 0);
            document.execCommand('insertText', false, 'Edited ');
            return true
            """)
        try await until("edit reported") { document.isDocumentEdited }
        check(document.isDocumentEdited, "typing marks the document edited")

        editor.undoEdit(nil)
        try await until("undo reported") { !document.isDocumentEdited }
        check(!document.isDocumentEdited, "undoing back to the saved text clears the edited state")

        editor.redoEdit(nil)
        try await until("redo reported") { document.isDocumentEdited }
        try await save(document)
        let saved = try String(contentsOf: url, encoding: .utf8)
        check(saved.contains("# Edited Heading one\n"), "the edit is saved as markdown")
        check(saved.hasPrefix("---\ntitle: Sample\n"), "front matter survives the save")
        check(saved.contains("- [x] done") && saved.contains("| :-: |"), "GFM survives the save")
        check(!document.isDocumentEdited, "saving clears the edited state")

        try "# Changed on disk\n".write(to: url, atomically: true, encoding: .utf8)
        try document.revert(toContentsOf: url, ofType: document.fileType!)
        try await until("revert rendered") {
            try await js(page, "return document.querySelector('.ProseMirror h1')?.textContent") as? String == "Changed on disk"
        }
        check(!document.isDocumentEdited, "revert loads the file from disk")

        try await js(page, "document.querySelector('.ProseMirror').focus(); document.execCommand('selectAll'); return true")
        editor.formatSelection(menuItem("bold"))
        try await save(document)
        check(try String(contentsOf: url, encoding: .utf8) == "# **Changed on disk**\n", "menu formatting commands apply")

        document.close()

        try await coEditing(in: url.deletingLastPathComponent())

        // `open -a editmd FILE` should work for any text file, not just .md.
        let folder = url.deletingLastPathComponent()
        for name in ["selftest-notes.txt", "selftest-README", "selftest-page.markdown"] {
            let file = folder.appending(path: name)
            try "plain *text*\n".write(to: file, atomically: true, encoding: .utf8)
            let opened = try? await NSDocumentController.shared.openDocument(withContentsOf: file, display: false).0
            check(opened is Document, "opens \(name) (\(opened?.fileType ?? "no type"))")
            opened?.close()
            try? FileManager.default.removeItem(at: file)
        }
        return failures == 0
    }

    /// Autosave, and another program editing the file while it is open.
    private mutating func coEditing(in folder: URL) async throws {
        let scratch = folder.appending(path: "selftest-coedit")
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let file = scratch.appending(path: "coedit.md")
        try "# Title\n\nFirst paragraph.\n\nSecond paragraph.\n".write(to: file, atomically: true, encoding: .utf8)
        let document = try await NSDocumentController.shared.openDocument(withContentsOf: file, display: false).0 as! Document
        document.makeWindowControllers()
        let page = (document.windowControllers.first as! EditorWindowController).bridge.webView
        let shown = { try await page.callAsyncJavaScript("return document.querySelector('.ProseMirror').textContent", contentWorld: .page) as? String ?? "" }
        let onDisk = { try String(contentsOf: file, encoding: .utf8) }
        try await until("editor rendered") { try await shown().contains("Second paragraph.") }

        // An agent rewrites the file in place while nothing is unsaved.
        let handle = try FileHandle(forWritingTo: file)
        try handle.truncate(atOffset: 0)
        try handle.write(contentsOf: Data("# Title\n\nFirst paragraph.\n\nSecond paragraph, by an agent.\n".utf8))
        try handle.close()
        try await until("in-place write shown") { try await shown().contains("by an agent") }
        check(!document.isDocumentEdited, "a change written in place shows up, and the document stays clean")

        // Then replaces it atomically, as most editors and tools do.
        try "# Title\n\nFirst paragraph.\n\nSecond paragraph, by an agent.\n\nThird.\n".write(to: file, atomically: true, encoding: .utf8)
        try await until("atomic write shown") { try await shown().contains("Third.") }
        check(!document.isDocumentEdited, "an atomic replacement shows up too")

        // The user types while the agent edits another paragraph.
        try await type("My ", intoFirst: "h1", page)
        try await until("edit reported") { document.isDocumentEdited }
        try "# Title\n\nFirst paragraph, edited.\n\nSecond paragraph, by an agent.\n\nThird.\n".write(to: file, atomically: true, encoding: .utf8)
        let merged = "# My Title\n\nFirst paragraph, edited.\n\nSecond paragraph, by an agent.\n\nThird.\n"
        try await until("both edits saved") { try onDisk() == merged }
        check(try onDisk() == merged, "unsaved edits and the agent's edit are merged and autosaved")
        try await until("save settled") { !document.isDocumentEdited && document.saveLabel == .saved }
        check(document.saveLabel == .saved, "the window says it saved")
        try await until("label hidden") { document.saveLabel == .none }
        check(document.saveLabel == .none, "and the label goes away")

        // Two saves at once (Cmd-S during an autosave) take turns.
        try await type("Twice ", intoFirst: "h1", page)
        try await until("edit reported") { document.isDocumentEdited }
        async let first: Void = Self.save(document, to: file)
        async let second: Void = Self.save(document, to: file)
        _ = try await (first, second)
        check(try onDisk().hasPrefix("# Twice My Title") && !document.isDocumentEdited, "overlapping saves both succeed")
        (document.windowControllers.first as! EditorWindowController).undoEdit(nil)
        try await until("undo after saves") { try await shown().hasPrefix("My Title") }
        check(try await shown().hasPrefix("My Title"), "and keep undo history")
        try await until("undo saved") { try onDisk().hasPrefix("# My Title") }

        // A save that fails says so, and the next edit tries again.
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: scratch.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: scratch.path) }
        try await type("Unsaved ", intoFirst: "h1", page)
        try await until("failure shown") { if case .failed = document.saveLabel { true } else { false } }
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: scratch.path)
        if case .failed(let reason) = document.saveLabel {
            check(!reason.isEmpty, "a failed save shows \"\(document.saveLabel.text)\" with the reason")
        } else {
            check(false, "a failed save shows Not Saved")
        }
        try await type("Retried ", intoFirst: "h1", page)
        try await until("retry saved") { try onDisk().hasPrefix("# Retried Unsaved My Title") }
        try await until("label cleared") { document.saveLabel == .saved || document.saveLabel == .none }
        check(try onDisk().hasPrefix("# Retried Unsaved My Title"), "the next edit saves again")

        // Closing with an unsaved edit saves it rather than asking.
        try await type("Closing ", intoFirst: "h1", page)
        try await until("edit reported") { document.isDocumentEdited }
        let answer = CloseAnswer()
        document.canClose(withDelegate: answer, shouldClose: #selector(CloseAnswer.document(_:shouldClose:contextInfo:)), contextInfo: nil)
        try await until("close answered") { answer.shouldClose != nil }
        check(answer.shouldClose == true && (try onDisk()).hasPrefix("# Closing Retried"), "closing saves unsaved edits")
        document.close()
    }

    private func type(_ text: String, intoFirst selector: String, _ page: WKWebView) async throws {
        try await js(page, """
            const node = document.querySelector('.ProseMirror \(selector)').firstChild;
            document.querySelector('.ProseMirror').focus();
            getSelection().setBaseAndExtent(node, 0, node, 0);
            document.execCommand('insertText', false, \(String(reflecting: text)));
            return true
            """)
    }

    private func menuItem(_ command: String) -> NSMenuItem {
        let item = NSMenuItem()
        item.representedObject = command
        return item
    }

    private func save(_ document: Document) async throws {
        try await Self.save(document, to: url)
    }

    private static func save(_ document: Document, to target: URL) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            document.save(to: target, ofType: document.fileType!, for: .saveOperation) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
    }

    private mutating func check(_ condition: Bool, _ label: String) {
        print("\(condition ? "ok  " : "FAIL") \(label)")
        if !condition { failures += 1 }
    }

    @discardableResult
    private func js(_ page: WKWebView, _ body: String) async throws -> Any? {
        try await page.callAsyncJavaScript(body, contentWorld: .page)
    }

    private func until(_ what: String, _ condition: () async throws -> Bool) async throws {
        for _ in 0..<100 {
            if (try? await condition()) == true { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        throw CocoaError(.userCancelled, userInfo: [NSLocalizedDescriptionKey: "timed out waiting for \(what)"])
    }
}

/// Receives NSDocument's `canClose` answer.
private final class CloseAnswer: NSObject {
    var shouldClose: Bool?

    @objc func document(_ document: NSDocument, shouldClose: Bool, contextInfo: UnsafeMutableRawPointer?) {
        self.shouldClose = shouldClose
    }
}
