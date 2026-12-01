import EditmdCore
import Foundation
import Testing

@Suite struct ThemeColorTests {
    @Test(arguments: [
        ("#fff", "#ffffff"), ("#0969DA", "#0969da"), ("#00000080", "#00000080"), ("#000000ff", "#000000"),
    ])
    func parsesHex(input: String, hex: String) {
        #expect(ThemeColor(hex: input)?.hex == hex)
    }

    @Test(arguments: ["", "#", "red", "0969da", "#12345", "#ggg", "#fff;}", "#ff0000 url(x)", "#１２３"])
    func rejectsAnythingElse(input: String) {
        #expect(ThemeColor(hex: input) == nil)
    }

    @Test func contrast() {
        let black: ThemeColor = "#000000"
        let white: ThemeColor = "#ffffff"
        #expect(abs(black.contrast(with: white) - 21) < 0.001)
        #expect(white.contrast(with: white) == 1)
    }
}

@Suite struct FontNameTests {
    @Test(arguments: ["Charter", "SF Mono", "ui-serif", "Iowan Old Style", "Hiragino Sans W3"])
    func accepts(name: String) {
        #expect(FontName(name)?.name == name)
    }

    @Test(arguments: ["", "  ", "Charter\"; } body { color: red", "a;b", "a{b", "x)", "a'b", "a\\b", "a\nb", "url(x)"])
    func rejects(name: String) {
        #expect(FontName(name) == nil)
    }

    @Test func quotesFamiliesButNotGenerics() {
        #expect(FontName("Charter")?.css == "\"Charter\"")
        #expect(FontName("ui-serif")?.css == "ui-serif")
    }

    /// Whatever text a theme file holds, a font name that gets through can't
    /// end a declaration, a rule or a string in the stylesheet.
    @Test func noNameBreaksOutOfItsDeclaration() {
        var rng = SplitMix64(state: 7)
        let pool = Array("abcXYZ019 -_.&+;:{}()\"'\\/*<>@!#,\n\t\u{0}é")
        for _ in 0..<5_000 {
            let text = String((0..<Int.random(in: 0...12, using: &rng)).map { _ in pool.randomElement(using: &rng)! })
            guard let font = FontName(text) else { continue }
            #expect(!font.name.contains { ";:{}()\"'\\/*<>@!#,\n\t\u{0}".contains($0) }, "\(text.debugDescription)")
        }
    }
}

@Suite struct ThemeFileTests {
    private func theme(_ json: String) throws -> Theme {
        try Theme(id: "test", json: Data(json.utf8))
    }

    private func error(_ json: String) -> Theme.FileError? {
        do {
            _ = try theme(json)
            return nil
        } catch {
            return error as? Theme.FileError
        }
    }

    @Test func leftOutValuesComeFromTheDefault() throws {
        let t = try theme(##"{"name": "Mine", "size": 18, "dark": {"accent": "#ff0000", "agents": ["#00ff00"]}}"##)
        #expect(t.name == "Mine")
        #expect(t.typography.size == 18)
        #expect(t.typography.lineHeight == Typography.default.lineHeight)
        #expect(t.light == nil)
        #expect(t.appearance == .dark)
        var expected = Palette.defaultDark
        expected.accent = "#ff0000"
        expected.agents[0] = "#00ff00"
        #expect(t.dark == expected)
    }

    @Test func nameFallsBackToTheId() throws {
        #expect(try theme(##"{"light": {}}"##).name == "test")
    }

    @Test func needsAPalette() {
        #expect(error(##"{"name": "x"}"##)?.path == "")
        #expect(Palettes(light: nil, dark: nil) == nil)
        #expect(Palettes(light: nil, dark: .defaultDark) == .darkOnly(.defaultDark))
    }

    @Test(arguments: [
        (##"{"light": {"accent": "blue"}}"##, "light.accent"),
        (##"{"dark": {"agents": ["#fff", "nope"]}}"##, "dark.agents[1]"),
        (##"{"light": {}, "size": 200}"##, "size"),
        (##"{"light": {}, "fonts": {"body": "x;y"}}"##, "fonts.body"),
        (##"{"light": {"text": 3}}"##, "light.text"),
        (##"{"light": {"agents": ["#000", "#000", "#000", "#000", "#000", "#000", "#000"]}}"##, "light.agents"),
    ])
    func namesTheBadValue(json: String, path: String) {
        #expect(error(json)?.path == path)
    }

    @Test func rejectsWhatIsNotJSON() {
        #expect(error("{") != nil)
        #expect(error("[]") != nil)
    }

    @Test(arguments: Theme.builtIn)
    func roundTrips(theme: Theme) throws {
        #expect(try Theme(id: theme.id, json: theme.json()) == theme)
    }
}

@Suite struct ThemeCSSTests {
    @Test func bothPalettesFollowTheSystem() {
        let css = ThemeCSS.stylesheet(for: .default)
        #expect(css.contains("color-scheme: light dark;"))
        #expect(css.contains("@media (prefers-color-scheme: dark)"))
        #expect(css.contains("--accent: #4493f8;"))
    }

    @Test func onePaletteLocksTheAppearance() {
        let dark = Theme(id: "d", name: "D", palettes: .darkOnly(.defaultDark))
        let css = ThemeCSS.stylesheet(for: dark)
        #expect(css.contains("color-scheme: dark;"))
        #expect(!css.contains("prefers-color-scheme"))
        // Printing still uses a light palette.
        #expect(css.contains("@media print {\n  :root {\n    color-scheme: light;\n    --text: #1f2328;"))
    }

    @Test func fontsFallBackToThePageStacks() {
        let css = ThemeCSS.stylesheet(for: .paper)
        #expect(css.contains("--font-body: \"Charter\", \(ThemeCSS.bodyFallback);"))
        #expect(css.contains("--font-mono: \(ThemeCSS.codeFallback);"))
        #expect(css.contains("--font-size: 17px;"))
        #expect(css.contains("--measure: 40rem;"))
    }

    @Test func aNameCannotEndTheComment() {
        let theme = Theme(id: "x", name: "a */ body { color: red } /*", palettes: .lightOnly(.defaultLight))
        let css = ThemeCSS.stylesheet(for: theme)
        #expect(css.components(separatedBy: "*/").count == 2)
    }

    /// The default theme is the page's own stylesheet; if one changes, so
    /// must the other.
    @Test func defaultMatchesThePageStylesheet() throws {
        let url = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../web/src/style.css").standardizedFileURL
        let css = try String(contentsOf: url, encoding: .utf8)
        func declarations(in block: Substring) -> [String: String] {
            var result: [String: String] = [:]
            for line in block.split(separator: "\n") {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                guard trimmed.hasPrefix("--"), let colon = trimmed.firstIndex(of: ":") else { continue }
                result[String(trimmed[..<colon])] = trimmed[trimmed.index(after: colon)...]
                    .trimmingCharacters(in: CharacterSet(charactersIn: " ;"))
            }
            return result
        }
        let root = css[css.range(of: ":root {")!.upperBound...].prefix { $0 != "}" }
        let darkStart = css.range(of: "@media (prefers-color-scheme: dark) {\n  :root {")!.upperBound
        let dark = css[darkStart...].prefix { $0 != "}" }
        let page = declarations(in: root)
        let pageDark = page.merging(declarations(in: dark)) { $1 }
        let theme = Dictionary(uniqueKeysWithValues: ThemeCSS.variables(.defaultLight) + ThemeCSS.typography(.default))
        let themeDark = Dictionary(uniqueKeysWithValues: ThemeCSS.variables(.defaultDark))
        for (name, value) in theme {
            #expect(page[name] == value, "\(name)")
        }
        for (name, value) in themeDark {
            #expect(pageDark[name] == value, "dark \(name)")
        }
    }
}

@Suite struct BuiltInThemeTests {
    @Test func idsAreUnique() {
        #expect(Set(Theme.builtIn.map(\.id)).count == Theme.builtIn.count)
        #expect(Theme.builtIn.first == .default)
    }

    /// WCAG AA: 4.5 for text, 3 for the marks and bars agents' changes get.
    @Test(arguments: Theme.builtIn)
    func readable(theme: Theme) {
        for palette in [theme.light, theme.dark].compactMap({ $0 }) {
            let bg = palette.background
            for (name, color) in [("text", palette.text), ("muted", palette.muted), ("accent", palette.accent), ("danger", palette.danger)] {
                #expect(color.contrast(with: bg) >= 4.5, "\(theme.id) \(name) \(color) on \(bg): \(color.contrast(with: bg))")
            }
            #expect(palette.text.contrast(with: palette.surface) >= 4.5, "\(theme.id) text on surface")
            #expect(palette.onAccent.contrast(with: palette.accent) >= 3, "\(theme.id) tick on accent")
            for color in palette.agents + [palette.agentOther] {
                #expect(color.contrast(with: bg) >= 3, "\(theme.id) agent \(color) on \(bg): \(color.contrast(with: bg))")
            }
        }
    }
}
