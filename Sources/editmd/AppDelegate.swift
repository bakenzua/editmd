import AppKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationWillFinishLaunching(_ notification: Notification) {
        // Create the shared controller before AppKit makes a default one.
        _ = NSDocumentController.shared
        NSApp.mainMenu = MainMenu.make()
    }

    func applicationShouldOpenUntitledFile(_ sender: NSApplication) -> Bool {
        true
    }
}
