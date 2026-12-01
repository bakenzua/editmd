import EditmdCore
import Foundation
import WebKit

/// Installs `RemoteContent.blockingRules` on a web view, so the page loads
/// nothing from the network until the window allows remote images.
@MainActor
enum RemoteContentBlocker {
    /// Compiled once per launch and shared by every window. A compile that
    /// failed is not kept, so the next window tries again.
    private static var compiled: Task<WKContentRuleList?, Never>?

    /// Adds the blocking rules to `controller`. Await it before the page
    /// loads, or its first images could slip through.
    static func install(on controller: WKUserContentController) async {
        if let list = await ruleList() { controller.add(list) }
    }

    /// Lets everything load again in the web view that `controller` belongs to.
    static func uninstall(from controller: WKUserContentController) {
        controller.removeAllContentRuleLists()
    }

    private static func ruleList() async -> WKContentRuleList? {
        if let pending = compiled, let list = await pending.value { return list }
        let task = Task { await compile() }
        compiled = task
        return await task.value
    }

    /// The rules, compiled into WebKit's shared store. Another editmd process
    /// compiling them at the same moment (a headless check beside the app,
    /// say) can make that fail, so it tries again, then takes the list that
    /// process left in the store.
    private static func compile() async -> WKContentRuleList? {
        let store = WKContentRuleListStore.default()!
        var failure: (any Error)?
        for attempt in 0..<2 {
            if attempt > 0 { try? await Task.sleep(for: .milliseconds(200)) }
            do {
                return try await store.compileContentRuleList(
                    forIdentifier: RemoteContent.ruleListIdentifier,
                    encodedContentRuleList: RemoteContent.blockingRules
                )
            } catch {
                failure = error
            }
        }
        let stored = await withCheckedContinuation { continuation in
            store.lookUpContentRuleList(forIdentifier: RemoteContent.ruleListIdentifier) { list, _ in
                continuation.resume(returning: list)
            }
        }
        if let stored {
            NSLog("editmd: using the stored remote content rules: compiling them failed: %@", failure.map { String(describing: $0) } ?? "no error")
            return stored
        }
        // The page itself still never creates remote images, so a failure
        // here leaves only content it builds some other way, until the next
        // window tries again.
        NSLog("editmd: could not compile the remote content rules: %@", failure.map { String(describing: $0) } ?? "no error")
        return nil
    }
}
