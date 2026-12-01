import AppKit
import EditmdCore

/// The app's themes and the one in use. Every window shows the current
/// theme, and follows when it changes.
///
/// Built-in themes come with the app. The user's own are JSON files in
/// `~/Library/Application Support/editmd/Themes`, named by their file name.
@MainActor
final class ThemeStore {
    static let shared = ThemeStore()

    /// Posted when `current` changes.
    static let didChange = Notification.Name("editmd.themeDidChange")

    private static let defaultsKey = "theme"

    /// Starts as the default theme; `restore()` puts back the user's choice.
    private(set) var current: Theme = .default

    /// The stylesheet the editor page loads as `editmd://app/theme.css`.
    private(set) var css = ThemeCSS.stylesheet(for: .default)

    static var folder: URL {
        URL.applicationSupportDirectory.appending(path: "editmd/Themes", directoryHint: .isDirectory)
    }

    /// The built-in themes, then the user's, by name. A user theme with the
    /// id of a built-in one is left out, as is one that doesn't read.
    func themes() -> (builtIn: [Theme], user: [Theme]) {
        (Theme.builtIn, userThemes())
    }

    func theme(id: String) -> Theme? {
        Theme.builtIn(id: id) ?? userThemes().first { $0.id == id }
    }

    /// Use the theme the user chose last time, if it is still there.
    func restore() {
        guard let id = UserDefaults.standard.string(forKey: Self.defaultsKey), let theme = theme(id: id) else { return }
        apply(theme)
    }

    /// Use `theme` in every window. `remember` keeps it for the next launch.
    func select(_ theme: Theme, remember: Bool = true) {
        if remember { UserDefaults.standard.set(theme.id, forKey: Self.defaultsKey) }
        guard theme != current else { return }
        apply(theme)
        NotificationCenter.default.post(name: Self.didChange, object: self)
    }

    private func apply(_ theme: Theme) {
        current = theme
        css = ThemeCSS.stylesheet(for: theme)
    }

    private func userThemes() -> [Theme] {
        let files = (try? FileManager.default.contentsOfDirectory(at: Self.folder, includingPropertiesForKeys: nil)) ?? []
        return files
            .filter { $0.pathExtension.lowercased() == "json" }
            .compactMap { file -> Theme? in
                let id = file.deletingPathExtension().lastPathComponent
                guard Theme.builtIn(id: id) == nil else { return nil }
                do {
                    return try Theme(id: id, json: Data(contentsOf: file))
                } catch {
                    NSLog("editmd: skipped theme %@: %@", file.path, error.localizedDescription)
                    return nil
                }
            }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
}

extension Theme {
    /// The appearance windows take for this theme, or nil to follow the system.
    var nsAppearance: NSAppearance? {
        switch appearance {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }

    /// The page's background, for the window behind it: shows while the page
    /// loads and when it overscrolls.
    var windowBackground: NSColor {
        let light = (palettes.light ?? palettes.primary).background.nsColor
        let dark = (palettes.dark ?? palettes.primary).background.nsColor
        return NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
        }
    }
}

extension ThemeColor {
    var nsColor: NSColor {
        NSColor(srgbRed: CGFloat(red) / 255, green: CGFloat(green) / 255, blue: CGFloat(blue) / 255, alpha: CGFloat(alpha) / 255)
    }
}

/// The View › Theme submenu, listed afresh each time it opens so that new
/// theme files show up.
@MainActor
final class ThemeMenu: NSObject, NSMenuDelegate {
    static let shared = ThemeMenu()

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let store = ThemeStore.shared
        let (builtIn, user) = store.themes()
        for theme in builtIn { menu.addItem(item(for: theme, current: store.current)) }
        if !user.isEmpty {
            menu.addItem(.separator())
            for theme in user { menu.addItem(item(for: theme, current: store.current)) }
        }
    }

    private func item(for theme: Theme, current: Theme) -> NSMenuItem {
        let item = NSMenuItem(title: theme.name, action: #selector(choose(_:)), keyEquivalent: "")
        item.target = self
        item.representedObject = theme.id
        item.state = theme.id == current.id ? .on : .off
        return item
    }

    @objc private func choose(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String, let theme = ThemeStore.shared.theme(id: id) else { return }
        ThemeStore.shared.select(theme)
    }
}
