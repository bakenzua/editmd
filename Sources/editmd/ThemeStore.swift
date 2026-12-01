import AppKit
import CoreServices
import EditmdCore

/// The app's themes and the one in use. Every window shows the current
/// theme, and follows when it changes.
///
/// Built-in themes come with the app. The user's own are JSON files in
/// `~/Library/Application Support/editmd/Themes`, named by their file name.
/// Once `watch()` is called, the store rereads the folder whenever anything
/// in it changes, so editing the theme in use restyles every window as soon
/// as the file is saved. Which theme that means comes from `ThemeLibrary`.
@MainActor
final class ThemeStore {
    static let shared = ThemeStore()

    /// Posted when `current` changes.
    static let didChange = Notification.Name("editmd.themeDidChange")

    /// Posted when the folder has been read again and its files differ.
    static let filesDidChange = Notification.Name("editmd.themeFilesDidChange")

    private static let defaultsKey = "theme"

    /// Where the user's themes are. The self-test points it elsewhere.
    var folder = URL.applicationSupportDirectory.appending(path: "editmd/Themes", directoryHint: .isDirectory) {
        didSet {
            let watching = watcher != nil
            watcher = nil
            if watching { watch() } else { reload() }
        }
    }

    /// The user's theme files as last read.
    private(set) var library = ThemeLibrary(entries: [])

    /// The theme the user chose, which `current` shows unless its file is
    /// missing or broken.
    private(set) var selectedID: String?

    /// Starts as the default theme; `restore()` puts back the user's choice.
    private(set) var current: Theme = .default

    /// The stylesheet the editor page loads as `editmd://app/theme.css`.
    private(set) var css = ThemeCSS.stylesheet(for: .default)

    private var watcher: FolderWatcher?

    private init() {
        library = readFolder()
    }

    func theme(id: String) -> Theme? {
        library.theme(id: id)
    }

    /// The file that holds the user's theme `id`.
    func url(forID id: String) -> URL {
        folder.appending(path: "\(id).json", directoryHint: .notDirectory)
    }

    /// Use the theme the user chose last time. If its file is broken or gone,
    /// windows show the default until it is back.
    func restore() {
        selectedID = UserDefaults.standard.string(forKey: Self.defaultsKey)
        apply(library.resolve(selected: selectedID, shown: current))
    }

    /// Use `theme` in every window. `remember` keeps it for the next launch.
    func select(_ theme: Theme, remember: Bool = true) {
        selectedID = theme.id
        if remember { UserDefaults.standard.set(theme.id, forKey: Self.defaultsKey) }
        guard theme != current else { return }
        apply(theme)
        NotificationCenter.default.post(name: Self.didChange, object: self)
    }

    /// Reread the folder whenever it changes, creating it so there is
    /// something to watch.
    func watch() {
        guard watcher == nil else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        watcher = FolderWatcher(folder) { [weak self] in self?.reload() }
        // Anything written before the watcher started.
        reload()
    }

    /// Read the folder again, and restyle windows if the theme they should
    /// show has changed.
    func reload() {
        let read = readFolder()
        if read != library {
            library = read
            NotificationCenter.default.post(name: Self.filesDidChange, object: self)
        }
        let theme = library.resolve(selected: selectedID, shown: current)
        guard theme != current else { return }
        apply(theme)
        NotificationCenter.default.post(name: Self.didChange, object: self)
    }

    /// What `importTheme` does when a file with the imported name is there.
    enum ImportConflict {
        case replace, keepBoth
    }

    /// Copies the theme file at `source` into the folder and uses it. Throws
    /// the file's first problem, copying nothing, if it isn't a theme.
    @discardableResult
    func importTheme(from source: URL, onConflict conflict: ImportConflict) throws -> Theme {
        let data = try Data(contentsOf: source)
        let base = source.deletingPathExtension().lastPathComponent
        // Checked under its own name first, so the error is about the file
        // the user picked rather than a renamed copy.
        _ = try Theme(id: base, json: data)
        let id: String
        if source.deletingLastPathComponent().standardizedFileURL.resolvingSymlinksInPath() == folder.standardizedFileURL.resolvingSymlinksInPath() {
            id = base
        } else {
            id = conflict == .replace && ThemeLibrary.builtIn(matching: base) == nil ? base : library.freeID(for: base)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: url(forID: id), options: .atomic)
        }
        reload()
        let theme = try Theme(id: id, json: data)
        select(theme)
        return theme
    }

    private func apply(_ theme: Theme) {
        current = theme
        css = ThemeCSS.stylesheet(for: theme)
    }

    private func readFolder() -> ThemeLibrary {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return ThemeLibrary(entries: files.map { (fileName: $0.lastPathComponent, data: try? Data(contentsOf: $0)) })
    }
}

/// Calls back on the main thread when anything in a folder changes, a file
/// written in place included. FSEvents gathers a burst of changes (an editor
/// saving through a temporary file, say) into one call.
@MainActor
private final class FolderWatcher {
    private var stream: FSEventStreamRef?
    private let onChange: () -> Void

    init(_ folder: URL, onChange: @escaping () -> Void) {
        self.onChange = onChange
        var context = FSEventStreamContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(), retain: nil, release: nil, copyDescription: nil)
        let callback: FSEventStreamCallback = { _, info, _, _, _, _ in
            guard let info else { return }
            let watcher = Unmanaged<FolderWatcher>.fromOpaque(info).takeUnretainedValue()
            MainActor.assumeIsolated { watcher.onChange() }
        }
        // FSEvents reports real paths, so a folder reached through a symbolic
        // link (/tmp, say) is watched where it really is.
        let path = folder.resolvingSymlinksInPath().path(percentEncoded: false)
        guard let stream = FSEventStreamCreate(
            nil, callback, &context, [path] as CFArray,
            FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 0.2,
            FSEventStreamCreateFlags(kFSEventStreamCreateFlagFileEvents | kFSEventStreamCreateFlagWatchRoot)
        ) else {
            NSLog("editmd: could not watch %@ for theme changes", path)
            return
        }
        FSEventStreamSetDispatchQueue(stream, .main)
        FSEventStreamStart(stream)
        self.stream = stream
    }

    deinit {
        // The stream holds an unretained pointer to self, so it must not
        // outlive it.
        if let stream {
            FSEventStreamStop(stream)
            FSEventStreamInvalidate(stream)
            FSEventStreamRelease(stream)
        }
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
