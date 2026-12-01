# Support

Wash is experimental, author-operated software. The issue tracker is for reproducible defects and narrowly scoped proposals; there is no service-level commitment or guarantee that private host formats will remain compatible.

## Supported boundaries

- **Claude Code 2.1.332 on macOS, `sdk-cli` saved transcripts:** read-only saved-text preview of explicitly selected completed plain-text turns. It does not verify the context Claude would load. See the [Claude installer and preview guide](docs/claude-code.md).
- **Pi 1.6.0 on macOS, exact restricted local profile:** active-branch preview, user-authored correction review, and explicit manual-copy display. Other Pi versions, platforms, remote modes, abbreviated launches, active-tool profiles, or incompatible settings are not covered. Native publication remains held.
- **Codex plugin 0.1.0 with Codex 0.172.0 mechanics smoke:** manual handoff only. The user reviews and pastes the draft into a fresh chat; the plugin does not create, switch, clone, publish, or resume a chat.

The Claude and Pi shipping artifacts contain no publication writer, automatic suggestion selector, model provider integration, suggestion evaluator, or draft injector. The Codex package adds no Wash tools, hooks, scripts, writers, or session-control implementation. These statements do not constrain unrelated host capabilities.

The portable Node 22/24 CI matrix is not evidence of installed host support or native publication. Reduce issue reports to synthetic fixtures whenever possible. Never post private transcripts, credentials, unredacted manifests, session paths, or source material you are not authorized to disclose. Security problems belong in a private GitHub Security Advisory as described in [`SECURITY.md`](SECURITY.md).
