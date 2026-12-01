import Foundation

/// The stylesheet that applies a theme to the editor page. It only sets the
/// variables that the page's own stylesheet is written in, and loads after
/// it, so it wins over the page's defaults.
public enum ThemeCSS {
    /// The page's own font stacks, which a theme's fonts fall back to.
    public static let bodyFallback = #"-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif"#
    public static let codeFallback = #"ui-monospace, "SF Mono", Menlo, monospace"#

    public static func stylesheet(for theme: Theme) -> String {
        var css = "/* \(comment(theme.name)) */\n"
        guard let base = theme.light ?? theme.dark else {
            return css + rule(":root", typography(theme.typography))
        }
        let scheme = switch theme.appearance {
        case .system: "light dark"
        case .light: "light"
        case .dark: "dark"
        }
        css += rule(":root", [("color-scheme", scheme)] + typography(theme.typography) + variables(base))
        if theme.appearance == .system, let dark = theme.dark {
            css += "@media (prefers-color-scheme: dark) {\n" + rule(":root", variables(dark), indent: "  ") + "}\n"
        }
        css += "@media print {\n" + rule(":root", [("color-scheme", "light")] + variables(theme.printPalette), indent: "  ") + "}\n"
        return css
    }

    /// The page's variables for `palette`, in the stylesheet's names.
    public static func variables(_ palette: Palette) -> Declarations {
        var pairs: Declarations = [
            ("--text", palette.text.hex),
            ("--muted", palette.muted.hex),
            ("--faint", palette.faint.hex),
            ("--bg", palette.background.hex),
            ("--surface", palette.surface.hex),
            ("--border", palette.border.hex),
            ("--accent", palette.accent.hex),
            ("--on-accent", palette.onAccent.hex),
            ("--danger", palette.danger.hex),
        ]
        for (index, color) in palette.agents.enumerated() {
            pairs.append(("--agent-\(index)", color.hex))
        }
        pairs.append(("--agent-unknown", palette.agentOther.hex))
        return pairs
    }

    public typealias Declarations = [(String, String)]

    /// The page's variables for `t`.
    public static func typography(_ t: Typography) -> Declarations {
        [
            ("--font-body", t.bodyFont.map { "\($0.css), \(bodyFallback)" } ?? bodyFallback),
            ("--font-mono", t.codeFont.map { "\($0.css), \(codeFallback)" } ?? codeFallback),
            ("--font-size", "\(number(t.size))px"),
            ("--line-height", number(t.lineHeight)),
            ("--measure", "\(number(t.width))rem"),
            ("--heading-weight", "\(t.headingWeight)"),
        ]
    }

    private static func rule(_ selector: String, _ declarations: Declarations, indent: String = "") -> String {
        var css = "\(indent)\(selector) {\n"
        for (property, value) in declarations {
            css += "\(indent)  \(property): \(value);\n"
        }
        return css + "\(indent)}\n"
    }

    private static func number(_ value: Double) -> String {
        String(format: "%g", value)
    }

    /// A theme name inside a CSS comment, unable to close it.
    private static func comment(_ text: String) -> String {
        "Theme: " + text.replacingOccurrences(of: "*/", with: "* /").components(separatedBy: .newlines).joined(separator: " ")
    }
}
