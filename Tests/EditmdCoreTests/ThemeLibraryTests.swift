import EditmdCore
import Foundation
import Testing

@Suite struct ThemeLibraryTests {
    private func library(_ files: [String: String?]) -> ThemeLibrary {
        ThemeLibrary(entries: files.map { (fileName: $0.key, data: $0.value.map { Data($0.utf8) }) })
    }

    private let dusk = ##"{ "name": "Dusk", "dark": { "background": "#101820" } }"##
    private let broken = ##"{ "dark": { "background": "blue" } }"##

    @Test func readsVisibleJSONFilesByName() {
        let themes = library([
            "dusk.json": dusk, "a.JSON": ##"{ "name": "Amber", "light": {} }"##,
            ".dusk.json": dusk, "notes.txt": "x", "dusk.json~": dusk,
        ])
        #expect(themes.files.map(\.id) == ["a", "dusk"])
        #expect(themes.files.map(\.name) == ["Amber", "Dusk"])
        #expect(themes.theme(id: "dusk")?.dark?.background.hex == "#101820")
    }

    @Test func aBrokenFileIsListedWithWhy() {
        let themes = library(["dusk.json": broken, "gone.json": nil])
        #expect(themes.file(id: "dusk")?.problem?.path == "dark.background")
        #expect(themes.file(id: "dusk")?.name == "dusk")
        #expect(themes.file(id: "gone")?.problem?.message == "The file could not be read.")
        #expect(themes.theme(id: "dusk") == nil)
    }

    @Test(arguments: ["paper.json", "Paper.json", "HIGH-CONTRAST.json"])
    func aFileCannotStandInForABuiltInTheme(fileName: String) {
        let themes = library([fileName: dusk])
        #expect(themes.files.first?.problem?.message.contains("built-in theme") == true)
        #expect(themes.theme(id: "paper") == .paper)
    }

    @Test func choosingNothingOrABuiltInTheme() {
        let themes = library(["dusk.json": dusk])
        #expect(themes.resolve(selected: nil, shown: .paper) == .default)
        #expect(themes.resolve(selected: "quiet", shown: .default) == .quiet)
        #expect(themes.resolve(selected: "dusk", shown: .default).name == "Dusk")
    }

    @Test func aFileThatBreaksKeepsItsLastWorkingVersion() throws {
        let working = try #require(library(["dusk.json": dusk]).theme(id: "dusk"))
        let themes = library(["dusk.json": broken])
        #expect(themes.resolve(selected: "dusk", shown: working) == working)
    }

    @Test func aFileBrokenFromTheStartShowsTheDefault() {
        #expect(library(["dusk.json": broken]).resolve(selected: "dusk", shown: .default) == .default)
        #expect(library(["dusk.json": broken]).resolve(selected: "dusk", shown: .paper) == .default)
    }

    @Test func aDeletedFileShowsTheDefault() throws {
        let working = try #require(library(["dusk.json": dusk]).theme(id: "dusk"))
        #expect(library([:]).resolve(selected: "dusk", shown: working) == .default)
    }

    @Test func aFixedFileAppliesAgain() {
        let fixed = library(["dusk.json": ##"{ "dark": { "background": "#222222" } }"##])
        #expect(fixed.resolve(selected: "dusk", shown: .default).dark?.background.hex == "#222222")
    }

    @Test func importedFilesGetAFreeName() {
        let themes = library(["dusk.json": dusk, "Dusk 2.json": dusk, "mist.json": broken])
        #expect(themes.freeID(for: "Amber") == "Amber")
        #expect(themes.freeID(for: "dusk") == "dusk 3")
        #expect(themes.freeID(for: "DUSK") == "DUSK 3")
        #expect(themes.freeID(for: "mist") == "mist 2")
        #expect(themes.freeID(for: "Paper") == "Paper 2")
        #expect(themes.hasFile(id: "Dusk"))
        #expect(!themes.hasFile(id: "paper"))
    }
}
