/// The themes that come with the app.
extension Theme {
    public static let builtIn: [Theme] = [.default, .paper, .highContrast, .quiet]

    /// The theme with `id` among the built-in ones.
    public static func builtIn(id: String) -> Theme? {
        builtIn.first { $0.id == id }
    }

    /// The page's own look, as `web/src/style.css` defines it.
    public static let `default` = Theme(id: "default", name: "Default", light: .defaultLight, dark: .defaultDark)

    /// Warm paper and a serif, set a little larger in a narrower column, for
    /// reading long documents.
    public static let paper = Theme(
        id: "paper",
        name: "Paper",
        typography: Typography(bodyFont: FontName("Charter"), size: 17, lineHeight: 1.7, width: 40, headingWeight: 700),
        light: Palette(
            text: "#2b2722", muted: "#685f54", faint: "#a1978a", background: "#fbf8f1",
            surface: "#f2ece0", border: "#e2d9c8", accent: "#9a4b1c", onAccent: "#ffffff", danger: "#b42318",
            agents: ["#7a4fc4", "#2f7a3a", "#b5520f", "#b03a78", "#2a64b0", "#23757a"], agentOther: "#7a7064"
        ),
        dark: Palette(
            text: "#e9e2d6", muted: "#a89d8e", faint: "#786e62", background: "#22201c",
            surface: "#2d2a25", border: "#433e36", accent: "#e39a62", onAccent: "#22201c", danger: "#f0857a",
            agents: ["#b394f0", "#6cc07a", "#e8995a", "#ec8cbf", "#7fb0f0", "#5cc6cc"], agentOther: "#9a9083"
        )
    )

    /// Black on white (or white on black), with stronger borders and colors.
    public static let highContrast = Theme(
        id: "high-contrast",
        name: "High Contrast",
        typography: Typography(headingWeight: 700),
        light: Palette(
            text: "#000000", muted: "#333333", faint: "#595959", background: "#ffffff",
            surface: "#f0f0f0", border: "#6e6e6e", accent: "#0040c1", onAccent: "#ffffff", danger: "#b00020",
            agents: ["#6a1fc2", "#006b1f", "#a33d00", "#a0186a", "#0040c1", "#00646b"], agentOther: "#4d4d4d"
        ),
        dark: Palette(
            text: "#ffffff", muted: "#d0d0d0", faint: "#a6a6a6", background: "#000000",
            surface: "#1a1a1a", border: "#8c8c8c", accent: "#7cb4ff", onAccent: "#000000", danger: "#ff8a80",
            agents: ["#c9a6ff", "#5fe07a", "#ffab5c", "#ff8fd0", "#7cb4ff", "#5ce0e8"], agentOther: "#bdbdbd"
        )
    )

    /// Soft grays and muted colors, with more space between lines.
    public static let quiet = Theme(
        id: "quiet",
        name: "Quiet",
        typography: Typography(lineHeight: 1.75, width: 42, headingWeight: 600),
        light: Palette(
            text: "#37352f", muted: "#69675f", faint: "#a5a39d", background: "#f7f7f5",
            surface: "#efeeea", border: "#dddbd5", accent: "#4a6886", onAccent: "#ffffff", danger: "#a8433a",
            agents: ["#7b68a6", "#5a8a5f", "#a8744a", "#a35f85", "#5a7fa6", "#4f8a8c"], agentOther: "#85837d"
        ),
        dark: Palette(
            text: "#d9d8d4", muted: "#9b9a95", faint: "#6b6a66", background: "#191918",
            surface: "#232322", border: "#363634", accent: "#8fa9c4", onAccent: "#191918", danger: "#d98a80",
            agents: ["#a796cf", "#8cbf90", "#d1a07a", "#cf8fb2", "#8faed0", "#82bcbf"], agentOther: "#8a8984"
        )
    )
}

extension Palette {
    public static let defaultLight = Palette(
        text: "#1f2328", muted: "#656d76", faint: "#8c959f", background: "#ffffff",
        surface: "#f6f8fa", border: "#d8dee4", accent: "#0969da", onAccent: "#ffffff", danger: "#cf222e",
        agents: ["#8250df", "#1a7f37", "#bc4c00", "#bf3989", "#0969da", "#1b7c83"], agentOther: "#6e7781"
    )

    public static let defaultDark = Palette(
        text: "#e6edf3", muted: "#9198a1", faint: "#6e7681", background: "#1e1f22",
        surface: "#2a2c30", border: "#3d4148", accent: "#4493f8", onAccent: "#ffffff", danger: "#ff7b72",
        agents: ["#ab7df8", "#3fb950", "#f0883e", "#f778ba", "#4493f8", "#39c5cf"], agentOther: "#8b949e"
    )
}

/// Built-in palettes are written as hex literals; a typo fails at launch
/// and in the tests rather than quietly.
extension ThemeColor: ExpressibleByStringLiteral {
    public init(stringLiteral value: String) {
        guard let color = ThemeColor(hex: value) else { preconditionFailure("not a hex color: \(value)") }
        self = color
    }
}
