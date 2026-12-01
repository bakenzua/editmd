import Foundation

/// Reading and writing themes as JSON files:
///
///     {
///       "name": "Paper",
///       "fonts": { "body": "Charter", "code": null },
///       "size": 17, "lineHeight": 1.7, "width": 40, "headingWeight": 700,
///       "light": { "text": "#2b2722", "background": "#fbf8f1", … },
///       "dark": { … }
///     }
///
/// Anything left out takes the default theme's value, so a file can set just
/// a few colors. It needs at least one of `light` and `dark`; a theme with
/// only one keeps windows in that appearance.
extension Theme {
    public struct FileError: Error, Equatable, LocalizedError {
        /// Where in the file, such as `light.accent`; empty for the whole file.
        public var path: String
        public var message: String

        public var errorDescription: String? { path.isEmpty ? message : "\(path): \(message)" }
    }

    /// The theme in `data`, under `id`. Throws a `FileError` naming the first
    /// value that is wrong.
    public init(id: String, json data: Data) throws {
        let file: File
        do {
            file = try JSONDecoder().decode(File.self, from: data)
        } catch let error as DecodingError {
            throw FileError(decoding: error)
        } catch {
            throw FileError(path: "", message: "Not a theme file.")
        }
        if file.light == nil && file.dark == nil {
            throw FileError(path: "", message: "A theme needs a light palette, a dark one, or both.")
        }
        let name = file.name?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.init(
            id: id,
            name: name?.isEmpty == false ? name! : id,
            typography: try file.typography(),
            light: try file.light.map { try $0.palette(over: .defaultLight, at: "light") },
            dark: try file.dark.map { try $0.palette(over: .defaultDark, at: "dark") }
        )
    }

    /// The theme as a JSON file, with every value written out.
    public func json() -> Data {
        let t = typography
        let file = File(
            name: name,
            fonts: .init(body: t.bodyFont?.name, code: t.codeFont?.name),
            size: t.size, lineHeight: t.lineHeight, width: t.width, headingWeight: t.headingWeight,
            light: light.map(File.Colors.init), dark: dark.map(File.Colors.init)
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try! encoder.encode(file)
    }

    /// What a file holds, before checking. Every field may be missing.
    struct File: Codable {
        var name: String?
        var fonts: Fonts?
        var size: Double?
        var lineHeight: Double?
        var width: Double?
        var headingWeight: Int?
        var light: Colors?
        var dark: Colors?

        struct Fonts: Codable {
            var body: String?
            var code: String?
        }

        struct Colors: Codable {
            var text, muted, faint, background, surface, border, accent, onAccent, danger: String?
            var agents: [String]?
            var agentOther: String?

            init(_ palette: Palette) {
                text = palette.text.hex
                muted = palette.muted.hex
                faint = palette.faint.hex
                background = palette.background.hex
                surface = palette.surface.hex
                border = palette.border.hex
                accent = palette.accent.hex
                onAccent = palette.onAccent.hex
                danger = palette.danger.hex
                agents = palette.agents.map(\.hex)
                agentOther = palette.agentOther.hex
            }

            func palette(over base: Palette, at path: String) throws -> Palette {
                func color(_ value: String?, _ key: String, _ fallback: ThemeColor) throws -> ThemeColor {
                    guard let value else { return fallback }
                    guard let color = ThemeColor(hex: value.trimmingCharacters(in: .whitespaces)) else {
                        throw FileError(path: "\(path).\(key)", message: "\"\(value)\" is not a color. Use #rrggbb.")
                    }
                    return color
                }
                var agentColors = base.agents
                if let agents {
                    guard agents.count <= Palette.agentCount else {
                        throw FileError(path: "\(path).agents", message: "At most \(Palette.agentCount) colors.")
                    }
                    for (index, value) in agents.enumerated() {
                        agentColors[index] = try color(value, "agents[\(index)]", base.agents[index])
                    }
                }
                return Palette(
                    text: try color(text, "text", base.text),
                    muted: try color(muted, "muted", base.muted),
                    faint: try color(faint, "faint", base.faint),
                    background: try color(background, "background", base.background),
                    surface: try color(surface, "surface", base.surface),
                    border: try color(border, "border", base.border),
                    accent: try color(accent, "accent", base.accent),
                    onAccent: try color(onAccent, "onAccent", base.onAccent),
                    danger: try color(danger, "danger", base.danger),
                    agents: agentColors,
                    agentOther: try color(agentOther, "agentOther", base.agentOther)
                )
            }
        }

        init(name: String?, fonts: Fonts?, size: Double?, lineHeight: Double?, width: Double?, headingWeight: Int?, light: Colors?, dark: Colors?) {
            self.name = name
            self.fonts = fonts
            self.size = size
            self.lineHeight = lineHeight
            self.width = width
            self.headingWeight = headingWeight
            self.light = light
            self.dark = dark
        }

        func typography() throws -> Typography {
            func font(_ value: String?, _ key: String) throws -> FontName? {
                guard let value, !value.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
                guard let font = FontName(value) else {
                    throw FileError(path: "fonts.\(key)", message: "\"\(value)\" is not a font family name.")
                }
                return font
            }
            func number<T: Comparable & Numeric>(_ value: T?, _ key: String, _ range: ClosedRange<T>, _ fallback: T) throws -> T {
                guard let value else { return fallback }
                guard range.contains(value) else {
                    throw FileError(path: key, message: "Must be from \(range.lowerBound) to \(range.upperBound).")
                }
                return value
            }
            let base = Typography.default
            return Typography(
                bodyFont: try font(fonts?.body, "body"),
                codeFont: try font(fonts?.code, "code"),
                size: try number(size, "size", Typography.sizes, base.size),
                lineHeight: try number(lineHeight, "lineHeight", Typography.lineHeights, base.lineHeight),
                width: try number(width, "width", Typography.widths, base.width),
                headingWeight: try number(headingWeight, "headingWeight", Typography.headingWeights, base.headingWeight)
            )
        }
    }
}

extension Theme.FileError {
    init(decoding error: DecodingError) {
        func path(_ codingPath: [any CodingKey]) -> String {
            codingPath.map { $0.intValue.map { "[\($0)]" } ?? ".\($0.stringValue)" }.joined()
                .replacingOccurrences(of: ".[", with: "[")
                .trimmingCharacters(in: CharacterSet(charactersIn: "."))
        }
        switch error {
        case .typeMismatch(_, let context), .valueNotFound(_, let context):
            self.init(path: path(context.codingPath), message: "Wrong kind of value.")
        case .dataCorrupted(let context) where !context.codingPath.isEmpty:
            self.init(path: path(context.codingPath), message: "Wrong kind of value.")
        default:
            self.init(path: "", message: "Not valid JSON.")
        }
    }
}
