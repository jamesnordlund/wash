# Wash for Pi and Codex

**Pi 1.6.0 on macOS is preview/manual-copy only.** Wash does not approve, publish, or hand off a native resume command in any shipping Pi profile. Codex provides a separate manual handoff, not a clone workflow. Start with trusted disposable sessions.

## Build Pi from a trusted checkout

With Node.js 22+ and npm:

```sh
npm ci --ignore-scripts
npm run bundle:pi
```

Keep the complete `0.2.0` bundle at `build/pi/` together in a trusted location. Its `bundle.json` and `SHA256SUMS` bind the artifact inventory and bytes. The exact Pi peer dependency is `@earendil-works/pi-coding-agent` `1.6.0`.

## Launch the exact supported Pi profile

Start from the exact workspace recorded by the saved session. Configure Pi with these settings:

```json
{
  "cacheWarming": "off",
  "tuiMode": "fullscreen",
  "terminal": {
    "hyperlinks": false,
    "showImages": false
  }
}
```

Then use the canonical Pi 1.6.0 CLI in a local terminal with all documented restrictions:

```sh
cd /absolute/path/to/the/exact/saved/workspace
pi \
  --no-tools \
  --no-extensions \
  --no-mcp \
  --no-approve \
  --no-context-files \
  --no-skills \
  --no-prompt-templates \
  --no-themes \
  --offline \
  -e /absolute/path/to/Wash/build/pi/extension.ts \
  --session-dir /absolute/canonical/path/to/pi/sessions \
  --session SESSION_ID
```

All three standard streams must be local TTYs. Pi must be idle with zero active tools; the terminal must be at least 64 columns by 22 rows. The active session ID, session directory, and current workspace must exactly match the launch arguments and saved session. Use a normal CLI launch without Node execution flags.

The supported profile rejects remote/injected/debug state. Do not set `NODE_OPTIONS`, `PI_PACKAGE_DIR`, `PI_CODING_AGENT_SESSION_DIR`, `PI_TUI_WRITE_LOG`, `PI_TUI_DEBUG`, or `PI_TUI_DEBUG_REDRAW`, and do not launch through SSH or MOSH environment state. The extension verifies the canonical Pi package name/version, CLI path, and explicitly loaded extension path. An unsupported or undetectable launch keeps `/wash` registered but shows a static refusal before Wash reads the saved-session source.

These restrictions define the only covered preview profile; they are not a general Pi security sandbox. Pi can render saved transcript fields before `/wash` runs. Use only trusted disposable saved sessions.

## Preview an active saved session

1. In the idle Pi UI, enter `/wash`. Browse cuts on the active saved branch and check retained/omitted counts and nearby excerpts. Wash does not select a source by recency. Some cuts are unavailable when a supported prefix or closed tool pairs cannot be established.
2. Open **Edit full correction** and write the full multiline draft yourself. The editor is in memory and does not support external-editor actions. Read each preview page and verify the source, workspace, cut, and correction. If the display is too small or the source changes, cancel and start again.
3. After reviewing every page, choose **Show correction for manual copy**. Wash displays the correction; it does not copy, save, inject, or send it. Copy it yourself and verify the pasted text, including whitespace and wraps.

The workspace advisory is separate from the correction. Preview does not launch Git and cannot establish that the workspace is clean or reverted. Wash renders its review in the local component rather than Pi's OSC 7501 program-status text, but terminal logging/recording and Pi's earlier host rendering remain outside Wash's confidentiality guarantee.

Native Pi publication remains held. The shipping bundle contains no publication writer or callable publication path and no automatic cut selector, suggestion/model provider, evaluator, or draft injector. The supported flow makes no provider request and writes no session, audit, clone, correction, or workspace content.

## Manual Codex handoff

From a trusted checkout, install plugin version `0.1.0`. The supported mechanics smoke requires Codex `0.172.0`:

```sh
codex plugin marketplace add /absolute/path/to/Wash/packages/codex-handoff
codex plugin add wash-handoff@wash-local
```

In the source chat, select the installed `wash-handoff` skill or enter `$wash-handoff:wash-handoff`. Add constraints you want to carry forward. Review and edit the response labeled **Manual handoff — no clone created.** If the skill asks one focused question for missing information, answer it in the current chat first. Paste only the approved fenced draft into a fresh Codex chat yourself. If you do nothing, no handoff occurs.

The package adds metadata and one prompt skill only: no Wash tools, hooks, scripts, writers, chat switcher, clone creator, publisher, or resume mechanism. No full Codex `/wash` or native clone path ships, and Wash does not edit Codex private rollout files. The skill's instructions do not change ordinary Codex permissions. It uses only context Codex makes available to the current conversation and cannot recover omitted history. Review for correctness and sensitive information before pasting.

The exact Codex `0.172.0` loopback smoke uses a canned local provider and covers package/chat mechanics only. It is not a named-model run and does not establish grounding, prompt adherence, native continuation, or suggestion quality. See the [evaluation workstream](../evaluation/README.md#codex-grounding-fixture-prospective-not-executed) for the exercised mechanics and prospective, not-executed grounding fixture.

Remove the plugin with:

```sh
codex plugin remove wash-handoff@wash-local
```

See [compatibility](compatibility.md) for the evidence taxonomy and [limitations](limitations.md) for product boundaries.
