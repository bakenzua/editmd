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

    private func menuItem(_ command: String) -> NSMenuItem {
        let item = NSMenuItem()
        item.representedObject = command
        return item
    }

    private func save(_ document: Document) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            document.save(to: url, ofType: document.fileType!, for: .saveOperation) { error in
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
