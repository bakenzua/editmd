import AppKit
import EditmdCore
import UniformTypeIdentifiers

/// The View › Theme submenu, listed afresh each time it opens. A theme file
/// that doesn't read is listed with a warning, and choosing it says why.
@MainActor
final class ThemeMenu: NSObject, NSMenuDelegate {
    static let shared = ThemeMenu()

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let store = ThemeStore.shared
        let files = store.library.files
        // The user's choice, if the menu lists it; otherwise what windows show.
        let ticked = store.selectedID.flatMap { id in
            Theme.builtIn(id: id) != nil || store.library.file(id: id) != nil ? id : nil
        } ?? store.current.id
        for theme in Theme.builtIn {
            menu.addItem(item(theme.name, id: theme.id, ticked: ticked, action: #selector(choose(_:))))
        }
        if !files.isEmpty {
            menu.addItem(.separator())
            for file in files {
                if let problem = file.problem {
                    let item = item(file.name, id: file.id, ticked: ticked, action: #selector(showProblem(_:)))
                    item.image = NSImage(systemSymbolName: "exclamationmark.triangle", accessibilityDescription: "Can't be used")
                    item.toolTip = problem.localizedDescription
                    menu.addItem(item)
                } else {
                    menu.addItem(item(file.name, id: file.id, ticked: ticked, action: #selector(choose(_:))))
                }
            }
        }
        menu.addItem(.separator())
        let importItem = NSMenuItem(title: "Import Theme…", action: #selector(importTheme(_:)), keyEquivalent: "")
        importItem.target = self
        menu.addItem(importItem)
        let show = NSMenuItem(title: "Show Themes Folder", action: #selector(showFolder(_:)), keyEquivalent: "")
        show.target = self
        menu.addItem(show)
    }

    private func item(_ title: String, id: String, ticked: String, action: Selector) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        item.representedObject = id
        item.state = id == ticked ? .on : .off
        return item
    }

    @objc private func choose(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String, let theme = ThemeStore.shared.theme(id: id) else { return }
        ThemeStore.shared.select(theme)
    }

    /// A broken file can't be chosen, so the choice stays as it was, and the
    /// alert says what to fix.
    @objc private func showProblem(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String, let file = ThemeStore.shared.library.file(id: id) else { return }
        ThemeProblems.shared.show(file, consequence: "Fix the file, then choose the theme again.")
    }

    @objc private func importTheme(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.message = "Choose a theme file to copy into the Themes folder."
        panel.prompt = "Import"
        panel.allowedContentTypes = [.json]
        guard panel.runModal() == .OK, let source = panel.url else { return }
        let store = ThemeStore.shared
        let base = source.deletingPathExtension().lastPathComponent
        var conflict = ThemeStore.ImportConflict.keepBoth
        if store.library.hasFile(id: base), source.deletingLastPathComponent().standardizedFileURL != store.folder.standardizedFileURL {
            let alert = NSAlert()
            alert.messageText = "A theme named “\(base)” is already in the Themes folder."
            alert.informativeText = "Replace it with the one you’re importing, or keep both?"
            alert.addButton(withTitle: "Replace")
            alert.addButton(withTitle: "Keep Both")
            alert.addButton(withTitle: "Cancel")
            switch alert.runModal() {
            case .alertFirstButtonReturn: conflict = .replace
            case .alertSecondButtonReturn: conflict = .keepBoth
            default: return
            }
        }
        do {
            try store.importTheme(from: source, onConflict: conflict)
        } catch {
            let alert = NSAlert()
            alert.messageText = "“\(source.lastPathComponent)” can’t be used as a theme."
            alert.informativeText = error.localizedDescription
            alert.runModal()
        }
    }

    /// Opens the folder in the Finder, with the file of the theme in use
    /// selected if it is one of the user's.
    @objc private func showFolder(_ sender: Any?) {
        let store = ThemeStore.shared
        try? FileManager.default.createDirectory(at: store.folder, withIntermediateDirectories: true)
        if let id = store.selectedID, store.library.file(id: id) != nil {
            NSWorkspace.shared.activateFileViewerSelecting([store.url(forID: id)])
        } else {
            NSWorkspace.shared.open(store.folder)
        }
    }
}

/// Tells the user when the theme they chose comes from a file that no longer
/// reads: once for each new problem, so saving the same mistake twice doesn't
/// ask twice, and the alert goes away by itself once the file is fixed.
/// Problems in other theme files show only in the menu.
@MainActor
final class ThemeProblems {
    static let shared = ThemeProblems()

    /// The problem last reported for the chosen theme.
    private var reported: Theme.FileError?
    /// The alert on screen, if it is a sheet.
    private var sheet: (alert: NSAlert, window: NSWindow)?

    /// Starts watching for problems, and reports one the chosen theme
    /// already has.
    func start() {
        NotificationCenter.default.addObserver(forName: ThemeStore.filesDidChange, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { ThemeProblems.shared.check() }
        }
        check()
    }

    private func check() {
        let store = ThemeStore.shared
        guard let id = store.selectedID, let file = store.library.file(id: id), let problem = file.problem else {
            reported = nil
            dismiss()
            return
        }
        guard problem != reported else { return }
        reported = problem
        show(file, consequence: store.current.id == id
            ? "Windows keep the theme as it was until the file is fixed."
            : "Windows use the Default theme until the file is fixed.")
    }

    /// Shows what is wrong with `file`, on the front window if there is one.
    func show(_ file: ThemeLibrary.File, consequence: String) {
        dismiss()
        let alert = NSAlert()
        alert.messageText = "The theme file “\(file.fileName)” can’t be used."
        alert.informativeText = "\(file.problem?.localizedDescription ?? "")\n\n\(consequence)"
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Show in Finder")
        let url = ThemeStore.shared.url(forID: file.id)
        let respond = { (response: NSApplication.ModalResponse) in
            if response == .alertSecondButtonReturn { NSWorkspace.shared.activateFileViewerSelecting([url]) }
        }
        guard let window = NSApp.mainWindow ?? NSApp.keyWindow ?? NSApp.windows.first(where: { $0.isVisible && $0.windowController is EditorWindowController }) else {
            respond(alert.runModal())
            return
        }
        sheet = (alert, window)
        alert.beginSheetModal(for: window) { [weak self] response in
            MainActor.assumeIsolated {
                if self?.sheet?.alert === alert { self?.sheet = nil }
                respond(response)
            }
        }
    }

    private func dismiss() {
        guard let (alert, window) = sheet else { return }
        sheet = nil
        window.endSheet(alert.window, returnCode: .alertFirstButtonReturn)
    }
}
