import Foundation

/// How the editor looks: fonts and sizes, and a palette for light
/// appearance, dark appearance, or both.
///
/// A theme is only ever built from checked values (a `ThemeColor` is a
/// parsed hex color, a font name has no CSS punctuation), so the stylesheet
/// made from it can't carry anything but those values. That matters because
/// theme files come from anywhere, and a window that has loaded remote images
/// no longer blocks `url(…)` loads.
public struct Theme: Equatable, Sendable, Identifiable {
    /// Stable identifier: the file name, or a built-in theme's own.
    public var id: String
    public var name: String
    public var typography: Typography
    public var palettes: Palettes

    public init(id: String, name: String, typography: Typography = .default, palettes: Palettes) {
        self.id = id
        self.name = name
        self.typography = typography
        self.palettes = palettes
    }

    public init(id: String, name: String, typography: Typography = .default, light: Palette, dark: Palette) {
        self.init(id: id, name: name, typography: typography, palettes: .lightAndDark(light: light, dark: dark))
    }

    public var light: Palette? { palettes.light }
    public var dark: Palette? { palettes.dark }

    /// Which appearance the theme needs: either, when it has both palettes,
    /// or the only one it has.
    public enum Appearance: Sendable { case system, light, dark }

    public var appearance: Appearance {
        switch palettes {
        case .lightAndDark: .system
        case .lightOnly: .light
        case .darkOnly: .dark
        }
    }

    /// The palette to print with: paper is light.
    public var printPalette: Palette { light ?? Palette.defaultLight }
}

/// A theme's palettes: one for each appearance, or one that the theme keeps
/// windows in. Never none, so there is always something to draw with.
public enum Palettes: Equatable, Sendable {
    case lightAndDark(light: Palette, dark: Palette)
    case lightOnly(Palette)
    case darkOnly(Palette)

    /// Nil when given neither.
    public init?(light: Palette?, dark: Palette?) {
        switch (light, dark) {
        case let (light?, dark?): self = .lightAndDark(light: light, dark: dark)
        case let (light?, nil): self = .lightOnly(light)
        case let (nil, dark?): self = .darkOnly(dark)
        case (nil, nil): return nil
        }
    }

    public var light: Palette? {
        switch self {
        case .lightAndDark(let light, _), .lightOnly(let light): light
        case .darkOnly: nil
        }
    }

    public var dark: Palette? {
        switch self {
        case .lightAndDark(_, let dark), .darkOnly(let dark): dark
        case .lightOnly: nil
        }
    }

    /// The palette the page starts from: the light one if there is one.
    public var primary: Palette { light ?? dark! }
}

public struct Typography: Equatable, Sendable {
    /// Font families, or nil for the system's. Checked by `FontName`.
    public var bodyFont: FontName?
    public var codeFont: FontName?
    /// Body text size in points; everything else scales with it.
    public var size: Double
    public var lineHeight: Double
    /// The text column's width, in multiples of the body size.
    public var width: Double
    public var headingWeight: Int

    public init(bodyFont: FontName? = nil, codeFont: FontName? = nil, size: Double = 16, lineHeight: Double = 1.65, width: Double = 46, headingWeight: Int = 650) {
        self.bodyFont = bodyFont
        self.codeFont = codeFont
        self.size = size
        self.lineHeight = lineHeight
        self.width = width
        self.headingWeight = headingWeight
    }

    public static let `default` = Typography()

    /// What each setting may be. Outside these, text gets unreadable or the
    /// layout breaks.
    public static let sizes: ClosedRange<Double> = 10...32
    public static let lineHeights: ClosedRange<Double> = 1...2.5
    public static let widths: ClosedRange<Double> = 20...120
    public static let headingWeights: ClosedRange<Int> = 100...900
}

/// The colors the page uses. Names match the stylesheet's variables.
public struct Palette: Equatable, Sendable {
    public var text: ThemeColor
    public var muted: ThemeColor
    /// Placeholders and the quietest labels.
    public var faint: ThemeColor
    public var background: ThemeColor
    /// Code blocks, table headers, front matter, the agent legend.
    public var surface: ThemeColor
    public var border: ThemeColor
    /// Links, the caret, selection, ticked checkboxes.
    public var accent: ThemeColor
    /// Drawn on the accent color, such as a checkbox's tick.
    public var onAccent: ThemeColor
    public var danger: ThemeColor
    /// One color per agent, given out in the order agents first edit a file.
    public var agents: [ThemeColor]
    /// Changes no agent reported.
    public var agentOther: ThemeColor

    /// How many agent colors the page cycles through.
    public static let agentCount = 6

    public init(text: ThemeColor, muted: ThemeColor, faint: ThemeColor, background: ThemeColor, surface: ThemeColor, border: ThemeColor, accent: ThemeColor, onAccent: ThemeColor, danger: ThemeColor, agents: [ThemeColor], agentOther: ThemeColor) {
        precondition(agents.count == Self.agentCount, "a palette has \(Self.agentCount) agent colors")
        self.text = text
        self.muted = muted
        self.faint = faint
        self.background = background
        self.surface = surface
        self.border = border
        self.accent = accent
        self.onAccent = onAccent
        self.danger = danger
        self.agents = agents
        self.agentOther = agentOther
    }
}

/// An sRGB color, parsed from `#rgb`, `#rrggbb` or `#rrggbbaa`.
public struct ThemeColor: Equatable, Hashable, Sendable, CustomStringConvertible {
    public var red: UInt8
    public var green: UInt8
    public var blue: UInt8
    public var alpha: UInt8

    public init(red: UInt8, green: UInt8, blue: UInt8, alpha: UInt8 = 255) {
        self.red = red
        self.green = green
        self.blue = blue
        self.alpha = alpha
    }

    public init?(hex: String) {
        guard hex.first == "#" else { return nil }
        let digits = hex.dropFirst()
        // ASCII only: isHexDigit also accepts full-width digits.
        guard digits.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return nil }
        let values: [UInt8]
        switch digits.count {
        case 3:
            values = digits.map { UInt8(String([$0, $0]), radix: 16)! } + [255]
        case 6, 8:
            let pairs = stride(from: 0, to: digits.count, by: 2).map { offset -> UInt8 in
                let start = digits.index(digits.startIndex, offsetBy: offset)
                return UInt8(digits[start...digits.index(after: start)], radix: 16)!
            }
            values = pairs.count == 3 ? pairs + [255] : pairs
        default:
            return nil
        }
        self.init(red: values[0], green: values[1], blue: values[2], alpha: values[3])
    }

    /// Lowercase `#rrggbb`, or `#rrggbbaa` when not opaque.
    public var hex: String {
        let channels = alpha == 255 ? [red, green, blue] : [red, green, blue, alpha]
        return "#" + channels.map { String(format: "%02x", $0) }.joined()
    }

    public var description: String { hex }

    /// WCAG relative luminance, ignoring alpha.
    public var luminance: Double {
        func linear(_ channel: UInt8) -> Double {
            let c = Double(channel) / 255
            return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }

    /// The WCAG contrast ratio between two colors, from 1 to 21. Body text
    /// wants at least 4.5.
    public func contrast(with other: ThemeColor) -> Double {
        let (a, b) = (luminance, other.luminance)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }
}

/// A font family name that is safe to put in a stylesheet: a CSS generic
/// family such as `ui-serif`, or a name of letters, digits, spaces and a few
/// marks found in real family names.
public struct FontName: Equatable, Hashable, Sendable, CustomStringConvertible {
    public let name: String

    public static let generics: Set<String> = [
        "serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui",
        "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded",
    ]

    public init?(_ name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: " -_.&+"))
        guard !trimmed.isEmpty, trimmed.count <= 100,
              trimmed.unicodeScalars.allSatisfy(allowed.contains)
        else { return nil }
        self.name = trimmed
    }

    public var isGeneric: Bool { Self.generics.contains(name) }

    /// As CSS: generic families bare, others quoted.
    public var css: String { isGeneric ? name : "\"\(name)\"" }

    public var description: String { name }
}
