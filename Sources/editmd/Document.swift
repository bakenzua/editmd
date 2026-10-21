import AppKit
import WebKit

/// A markdown file. NSDocument provides opening, saving, Save As, revert,
/// the edited dot and the unsaved-changes prompt; the editor page provides
/// the markdown to write.
///
/// The Objective-C name matches `NSDocumentClass` in Info.plist.
@objc(Document)
final class Document: NSDocument {
    /// The text as last read from or handed to disk.
    private(set) var text = ""
    private var hasBOM = false

    private var editor: EditorWindowController? {
        windowControllers.first as? EditorWindowController
    }

    override init() {
        super.init()
        hasUndoManager = false  // the editor page keeps its own history
    }

    // Classic explicit saving: Cmd-S writes the file, closing asks first.
    override class var autosavesInPlace: Bool { false }

    override func makeWindowControllers() {
        addWindowController(EditorWindowController())
    }

    override var fileURL: URL? {
        didSet {
            let directory = fileURL?.deletingLastPathComponent()
            onMain { $0.editor?.bridge.setDirectory(directory) }
        }
    }

    // MARK: Reading and writing

    override func read(from data: Data, ofType typeName: String) throws {
        let bom: [UInt8] = [0xEF, 0xBB, 0xBF]
        hasBOM = data.starts(with: bom)
        let body = hasBOM ? data.dropFirst(bom.count) : data
        guard let string = String(data: body, encoding: .utf8) ?? String(data: body, encoding: .windowsCP1252) else {
            throw CocoaError(.fileReadInapplicableStringEncoding)
        }
        text = string
        // On revert the window already exists and needs the new contents.
        let directory = fileURL?.deletingLastPathComponent()
        onMain { $0.editor?.bridge.load(string, directory: directory) }
    }

    override func data(ofType typeName: String) throws -> Data {
        (hasBOM ? Data([0xEF, 0xBB, 0xBF]) : Data()) + Data(text.utf8)
    }

    /// Every save (Save, Save As, Save To, saving from the close prompt) comes
    /// through here. Pull the markdown out of the page first, then let
    /// NSDocument write it through `data(ofType:)`.
    override func save(
        to url: URL,
        ofType typeName: String,
        for saveOperation: NSDocument.SaveOperationType,
        completionHandler: @escaping ((any Error)?) -> Void
    ) {
        guard let editor else {
            super.save(to: url, ofType: typeName, for: saveOperation, completionHandler: completionHandler)
            return
        }
        Task { @MainActor in
            let markdown: String
            do {
                markdown = try await editor.bridge.markdown()
            } catch {
                completionHandler(error)
                return
            }
            text = markdown
            super.save(to: url, ofType: typeName, for: saveOperation) { error in
                if error == nil, saveOperation != .saveToOperation {
                    editor.bridge.markSaved(markdown)
                }
                completionHandler(error)
            }
        }
    }

    /// NSDocument can call in from its file coordination queue (when the file
    /// moves, for example); the editor lives on the main actor.
    private func onMain(_ action: @escaping @MainActor (Document) -> Void) {
        if Thread.isMainThread {
            MainActor.assumeIsolated { action(self) }
        } else {
            DispatchQueue.main.async { [self] in action(self) }
        }
    }

    // MARK: Printing

    override func printOperation(withSettings printSettings: [NSPrintInfo.AttributeKey: Any]) throws -> NSPrintOperation {
        guard let webView = editor?.bridge.webView else { throw CocoaError(.featureUnsupported) }
        let info = printInfo.copy() as! NSPrintInfo
        info.dictionary().addEntries(from: printSettings)
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isVerticallyCentered = false
        let operation = webView.printOperation(with: info)
        // WKWebView prints blank pages unless its print view has a frame.
        operation.view?.frame = webView.bounds
        return operation
    }
}
