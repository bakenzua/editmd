import AppKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationWillFinishLaunching(_ notification: Notification) {
        // Create the shared controller before AppKit makes a default one.
        _ = NSDocumentController.shared
        NSApp.mainMenu = MainMenu.make()
        // Before any window opens, so the first one already has it.
        ThemeStore.shared.restore()
        ThemeStore.shared.watch()
        // Start listening for agents' reports before any file can change.
        _ = AgentEdits.shared
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // After the first windows open, so a problem with the chosen theme
        // can be shown on one.
        DispatchQueue.main.async { ThemeProblems.shared.start() }
    }

    func applicationShouldOpenUntitledFile(_ sender: NSApplication) -> Bool {
        true
    }
}
