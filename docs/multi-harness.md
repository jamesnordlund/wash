# Wash for Pi and Codex

**Pi 1.6.0 on macOS is preview-only.** Wash does not approve, publish, or hand off a native resume command in any shipping Pi profile. Codex has a separate manual handoff, not a clone workflow. Start with disposable sessions.

## Build Pi from a trusted checkout

With Node.js 22+ and npm:

```sh
npm ci --ignore-scripts
npm run bundle:pi
```

Keep the whole bundle together in a trusted location. To load it explicitly, start Pi from the saved session's workspace with `pi -e /absolute/path/to/Wash/build/pi/extension.ts`; no `pi install` is needed. The Pi bundle stays at `build/pi/` across Claude bundling, installation, and `npm run verify`. To remove all build outputs explicitly, run `npm run clean`.

## Preview an active saved session

Use a private terminal you control, not an agent-launched shell or a terminal the agent can drive. Open a trusted, disposable saved session in Pi. Wash works offline during preview; launching Pi, loading other extensions, or sending chat turns in Pi is outside that no-provider guarantee.

1. In the idle Pi UI, enter `/wash`. Browse cuts on the active saved branch. Check the retained and omitted counts and the nearby excerpts; Wash does not pick a source by recency. Some cuts are unavailable if Wash cannot establish a supported retained prefix or closed tool pairs. A retained compaction summary can still carry earlier reasoning.
2. Open **Edit full correction** and write the entire multiline draft yourself. Use the on-screen newline key; Esc cancels. The editor is in-memory and does not support Ctrl+G or any external-editor action. Read each preview page and check the source, workspace, cut, and correction. Each quoted string represents one line; quotes and the `↩` soft-wrap marks are display notation, not part of your draft. If the display is too small, enlarge the terminal and restart preview. If the source changes, start over.
3. After reviewing every page, choose **Show correction for manual copy**, edit, return to cut browsing, or cancel. The copy view only displays your correction. Wash never copies automatically, and the bytes your terminal puts on the clipboard when you copy are outside the preview guarantee. If the source becomes stale, run `/wash` and review again. Wash carries forward no prefix or session, calls no provider, and saves no draft, clone, or audit.

The workspace advisory appears separately from the correction. Preview does not launch Git: it cannot enforce a read-only, no-exec, no-network boundary for the query. **Git status unknown** does not mean clean or reverted. Check the workspace independently.

Wash renders excerpts and the draft in the local review component, not in Pi's OSC 7501 program-status message. The visible terminal output is not confidential from terminal logging, recording, or anyone who can read the terminal. Separately, Pi itself renders its saved-session transcript before Wash can inspect it. Wash does not make that host rendering safe for untrusted sources. See [compatibility](compatibility.md) for the publication hold and the distinction between installed preview and development tests.

## Manual Codex handoff

From a trusted checkout, on Codex 0.172.0:

```sh
codex plugin marketplace add /absolute/path/to/Wash/packages/codex-handoff
codex plugin add wash-handoff@wash-local
```

In the Codex chat you want to leave, select the installed `wash-handoff` skill or invoke
`$wash-handoff:wash-handoff`. Add any constraints you want to carry forward. Review the draft,
edit it if needed, then paste only the draft block into a fresh Codex chat. If the skill asks for
missing information, answer in the current chat first. If you ignore the draft, nothing else
happens. Remove the plugin with `codex plugin remove wash-handoff@wash-local`.

The reply is labeled **Manual handoff — no clone created.** This is a user-reviewed draft, not
an exact copy of the old chat. It uses the current Codex model and only the context Codex makes
available to that conversation; it cannot recover omitted history. The package adds no tools,
hooks, or scripts. The skill instructs Codex not to act on the draft; it does not change your
normal Codex permissions. Review the message for correctness and sensitive details before
pasting. No chat is switched, created, sent to, or resumed by the plugin itself.

The installed mention, same-chat response, and explicit paste into a fresh chat were exercised
on Codex 0.172.0 with `node scripts/smoke-codex-handoff.mjs` and a loopback provider. Three
separate synthetic grounding checks passed with the configured default model in the test
environment (`openai/gpt-6.2-sol`); that is not a general model-quality guarantee.

## Codex clone publication remains blocked

Disposable Codex 0.171.0 and 0.172.0 forks resumed in the ordinary terminal with the retained prefix and exact appended user correction at a loopback provider. But the supported readbacks tested on those builds omitted the correction. A passing fixture does not let Wash independently verify the effective context of each saved fork or bind that verification through handoff. Trusted source selection, human-only approval of the exact plan, and isolated automatic analysis are also unresolved. No full Codex `/wash` equivalent ships, and the manual skill is not a substitute. Wash does not edit Codex's private rollout files.
