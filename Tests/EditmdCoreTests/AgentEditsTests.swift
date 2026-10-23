import EditmdCore
import Foundation
import Testing

@Suite struct AgentEditReportTests {
    func report(_ json: String, _ environment: [String: String] = [:]) -> AgentEditReport? {
        AgentEditReport(payload: Data(json.utf8), environment: environment)
    }

    @Test func claudeEditBeforeItRuns() {
        let found = report("""
            {"session_id": "abc", "cwd": "/Users/me/notes", "hook_event_name": "PreToolUse",
             "transcript_path": "/Users/me/.claude/projects/x/abc.jsonl",
             "tool_name": "Edit", "tool_input": {"file_path": "/Users/me/notes/plan.md", "old_string": "a", "new_string": "b"}}
            """)
        #expect(found == AgentEditReport(author: AgentAuthor(id: "abc", name: "Claude · notes"), phase: .before, paths: ["/Users/me/notes/plan.md"]))
    }

    @Test func afterItRunsWithRelativePaths() {
        let found = report("""
            {"session_id": "abc", "cwd": "/Users/me/notes", "hook_event_name": "PostToolUse",
             "tool_input": {"file_path": "sub/../plan.md"}}
            """)
        #expect(found?.phase == .after)
        #expect(found?.paths == ["/Users/me/notes/plan.md"])
    }

    @Test func codexPatchesNameTheirFiles() {
        let patch = "*** Begin Patch\\n*** Update File: a.md\\n@@\\n-x\\n+y\\n*** Add File: /abs/b.md\\n+new\\n*** Delete File: c.md\\n*** End Patch\\n"
        let found = report("""
            {"session_id": "s", "cwd": "/w", "transcript_path": "/Users/me/.codex/sessions/s.jsonl",
             "tool_name": "apply_patch", "tool_input": {"command": ["apply_patch", "\(patch)"]}}
            """)
        #expect(found?.author.name == "Codex · w")
        #expect(found?.paths == ["/w/a.md", "/abs/b.md"])
    }

    @Test func subagentsAndGivenNames() {
        let json = """
            {"session_id": "abc", "agent_id": "x1", "agent_type": "Explore", "cwd": "/w", "tool_input": {"file_path": "/w/a.md"}}
            """
        #expect(report(json)?.author == AgentAuthor(id: "abc/x1", name: "Claude · w · Explore"))
        #expect(report(json, ["EDITMD_AGENT_NAME": "Reviewer"])?.author.name == "Reviewer · Explore")
    }

    @Test func nothingToReport() {
        #expect(report(#"{"session_id": "abc", "tool_input": {"command": "ls"}}"#) == nil)
        #expect(report(#"{"tool_input": {"file_path": "/a.md"}}"#) == nil)
        #expect(report("not json") == nil)
    }
}

@Suite struct AgentEditClaimsTests {
    let claude = AgentAuthor(id: "1", name: "Claude")
    let codex = AgentAuthor(id: "2", name: "Codex")

    func claim(_ author: AgentAuthor, _ phase: AgentEditReport.Phase, _ path: String = "/a.md") -> AgentEditReport {
        AgentEditReport(author: author, phase: phase, paths: [path])
    }

    @Test func aChangeIsTheClaimantsUntilShortlyAfterItsWrite() {
        var claims = AgentEditClaims()
        claims.report(claim(claude, .before), at: 0)
        #expect(claims.author(ofChangeTo: "/a.md", at: 120) == claude)  // after a permission prompt
        #expect(claims.author(ofChangeTo: "/b.md", at: 120) == nil)
        claims.report(claim(claude, .after), at: 121)
        #expect(claims.author(ofChangeTo: "/a.md", at: 123) == claude)
        #expect(claims.author(ofChangeTo: "/a.md", at: 125) == nil)
    }

    @Test func unansweredClaimsRunOut() {
        var claims = AgentEditClaims()
        claims.report(claim(claude, .before), at: 0)  // the write was denied
        #expect(claims.author(ofChangeTo: "/a.md", at: 601) == nil)
    }

    @Test func theLatestClaimantWins() {
        var claims = AgentEditClaims()
        claims.report(claim(claude, .before), at: 0)
        claims.report(claim(codex, .before), at: 1)
        #expect(claims.author(ofChangeTo: "/a.md", at: 2) == codex)
        claims.report(claim(codex, .after), at: 2)
        #expect(claims.author(ofChangeTo: "/a.md", at: 10) == claude)
    }

    @Test func pathsAreComparedThroughSymlinks() {
        #expect(AgentEditClaims.key(for: "/tmp/../tmp/x.md") == AgentEditClaims.key(for: "/private/tmp/x.md"))
    }
}
