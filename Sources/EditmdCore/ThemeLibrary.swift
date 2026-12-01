import Foundation

/// The user's theme files as last read, and the decisions that follow from
/// them: which theme windows show for the user's choice, and what name an
/// imported file gets.
///
/// The user's choice and the theme on screen are kept apart. A file that
/// breaks while its theme is in use (a typo while editing it, say) leaves
/// the last version that worked on screen, and once the file is fixed it
/// applies again; the choice itself only changes when the user makes another.
public struct ThemeLibrary: Equatable, Sendable {
    /// One theme file in the folder.
    public struct File: Equatable, Sendable {
        /// The file name without its extension, which is the theme's id.
        public var id: String
        /// The file's own name, for messages.
        public var fileName: String
        /// The theme, or why the file doesn't give one.
        public var theme: Result<Theme, Theme.FileError>

        /// What the menu calls it: the theme's name, or the file's if it
        /// doesn't read.
        public var name: String {
            (try? theme.get())?.name ?? id
        }

        public var problem: Theme.FileError? {
            if case .failure(let error) = theme { error } else { nil }
        }
    }

    /// The files, by name.
    public private(set) var files: [File]

    /// Reads the folder's entries: each one's file name and contents, nil
    /// where it couldn't be read. Only visible `.json` files are themes, so
    /// editors' hidden swap and backup files are left alone.
    public init(entries: [(fileName: String, data: Data?)]) {
        files = entries
            .filter { !$0.fileName.hasPrefix(".") && ($0.fileName as NSString).pathExtension.lowercased() == "json" }
            .map { entry in
                let id = (entry.fileName as NSString).deletingPathExtension
                return File(id: id, fileName: entry.fileName, theme: Self.read(id: id, data: entry.data))
            }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    private static func read(id: String, data: Data?) -> Result<Theme, Theme.FileError> {
        if let builtIn = builtIn(matching: id) {
            return .failure(Theme.FileError(path: "", message: "It has the same name as the built-in theme “\(builtIn.name)”. Rename the file to use it."))
        }
        guard let data else {
            return .failure(Theme.FileError(path: "", message: "The file could not be read."))
        }
        do {
            return .success(try Theme(id: id, json: data))
        } catch let error as Theme.FileError {
            return .failure(error)
        } catch {
            return .failure(Theme.FileError(path: "", message: "Not a theme file."))
        }
    }

    public func file(id: String) -> File? {
        files.first { $0.id == id }
    }

    /// The theme with `id`, built in or from a file that reads.
    public func theme(id: String) -> Theme? {
        Theme.builtIn(id: id) ?? file(id: id).flatMap { try? $0.theme.get() }
    }

    /// The theme windows should show for the user's choice `selected`, with
    /// `shown` the one they show now. A choice whose file no longer reads
    /// keeps `shown` if that is the choice's last working version; a choice
    /// with no theme behind it at all (its file deleted, or broken since
    /// launch) shows the default.
    public func resolve(selected: String?, shown: Theme) -> Theme {
        guard let selected else { return .default }
        if let theme = theme(id: selected) { return theme }
        if file(id: selected) != nil, shown.id == selected { return shown }
        return .default
    }

    /// An id for an imported file named `base`, taken by neither a file nor
    /// a built-in theme: `base` itself if it is free, else `base 2`, `base 3`
    /// and so on. File names on the Mac usually ignore case, so ids do here.
    public func freeID(for base: String) -> String {
        let taken = Set((files.map(\.id) + Theme.builtIn.map(\.id)).map { $0.lowercased() })
        if !taken.contains(base.lowercased()) { return base }
        var number = 2
        while taken.contains("\(base) \(number)".lowercased()) { number += 1 }
        return "\(base) \(number)"
    }

    /// Whether a file already uses `id`, ignoring case as the file system does.
    public func hasFile(id: String) -> Bool {
        files.contains { $0.id.lowercased() == id.lowercased() }
    }

    /// The built-in theme a file named `id` would clash with.
    public static func builtIn(matching id: String) -> Theme? {
        Theme.builtIn.first { $0.id.lowercased() == id.lowercased() }
    }
}
