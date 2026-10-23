import Foundation
import EditmdCore

/// Which agent changed which file. Agents' tool hooks run
/// `editmd --report-edit` before and after each edit; that posts the report
/// as a distributed notification, and the running app collects them here.
@MainActor
final class AgentEdits: NSObject {
    static let shared = AgentEdits()

    private nonisolated static let notification = Notification.Name("com.kirahowe.editmd.agentEdit")

    private var claims = AgentEditClaims()

    private override init() {
        super.init()
        // Delivered while the app is in the background too: that is when agents edit.
        DistributedNotificationCenter.default().addObserver(
            self, selector: #selector(received(_:)), name: Self.notification, object: nil, suspensionBehavior: .deliverImmediately
        )
    }

    /// The agent that changed the file at `url` just now, if one said so.
    func author(ofChangeTo url: URL) -> AgentAuthor? {
        claims.author(ofChangeTo: AgentEditClaims.key(for: url.path), at: ProcessInfo.processInfo.systemUptime)
    }

    @objc private func received(_ notification: Notification) {
        guard let info = notification.userInfo,
              let id = info["id"] as? String, let name = info["name"] as? String,
              let phase = (info["phase"] as? String).flatMap(AgentEditReport.Phase.init(rawValue:)),
              let paths = info["paths"] as? [String] else { return }
        let report = AgentEditReport(author: AgentAuthor(id: id, name: name), phase: phase, paths: paths)
        claims.report(report, at: ProcessInfo.processInfo.systemUptime)
    }

    /// `editmd --report-edit`: read a hook's JSON payload from stdin and pass
    /// it to the app. It prints nothing and always succeeds, so a hook never
    /// gets in an agent's way, whether or not the app is running.
    nonisolated static func reportFromHook() -> Never {
        let payload = FileHandle.standardInput.readDataToEndOfFile()
        if let report = AgentEditReport(payload: payload, environment: ProcessInfo.processInfo.environment) {
            DistributedNotificationCenter.default().postNotificationName(
                notification,
                object: nil,
                userInfo: [
                    "id": report.author.id,
                    "name": report.author.name,
                    "phase": report.phase.rawValue,
                    "paths": report.paths.map(AgentEditClaims.key(for:)),
                ],
                deliverImmediately: true
            )
        }
        exit(0)
    }
}
