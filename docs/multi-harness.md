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

Use `/wash` to carry the conversation up to a cut, plus your correction, into a fresh chat as plain text. The handoff includes the full supported user and assistant messages Pi loads at the cut, in order and with their roles. It is not a summary, cut excerpts, or raw session data. Later turns, sibling branches, and settings are not included.

1. In the idle Pi UI, enter `/wash`. Browse cuts on the active saved branch, check the retained and omitted counts and nearby excerpts, then choose **Use this cut**. Wash does not select a source by recency. A browsable cut is not necessarily eligible for a handoff.
2. Read the workspace advisory, then choose **Edit full correction** and write the full correction yourself. The multiline draft stays in memory; external-editor actions are not supported. The advisory does not run Git or tell you whether the workspace is clean or reverted.
3. Check the source, revision, directory, workspace, active leaf, and cut. Read all the history and the correction, which is quoted for review only. Choose **Acknowledge this page** on every page. When the separate choice appears, select **Show handoff for manual copy** only if you want to expose the copy view. Neither submitting the draft nor acknowledging review pages opens that view. Editing the correction or choosing another cut resets review progress.

**Use trusted text and cancel if anything is sensitive.** Wash cannot reliably detect secrets, including credentials pasted into a message. Wash displays the review locally, not in Pi's program-status text, and does not itself save, copy, or send the handoff. This is not a special privacy mode: normal Pi and terminal selection, clipboard shortcuts, debug actions, screen dumps, and recording can still capture text. Pi can also render the saved session before Wash opens.

### What fits in a handoff

- The saved prefix through the cut must match what Pi loads there, message for message. User messages may be plain strings or a single plain-text block. Assistant messages must end normally (`stopReason: "stop"`) and contain exactly one plain-text block. Ordinary model and thinking-level changes may be present as settings-only records; they are not copied. Tools (even matched calls and results), images or attachments, multiple or non-text blocks, compaction, context edits, and other unsupported or ambiguous retained entries are refused.
- All limits apply together: **32 MiB per saved-session read**, **64 retained messages**, **8,192 UTF-8 bytes and 120 logical lines for the correction** (counting a final empty line), and **16 KiB for the entire formatted handoff**, including labels and escapes. At the current terminal size, the review and copy views must each fit within **240 body rows** after wrapping; the review also counts the source details and warning. An individually valid correction can still exceed the combined limits.
- The correction must not be blank or contain literal `@@WASH`. Wash refuses unsafe text (such as tabs, carriage returns, and terminal controls) or text it cannot lay out safely. Refusal gives a reason without echoing unsafe content, with no partial handoff or correction-only fallback.

Cancel at any stage if you do not want to continue. Wash checks freshness before and during copy display. If the source changes (even in omitted or sibling history), the terminal resizes, or Wash can no longer verify the review or required Pi state, it will not open the copy view or will dismiss it if already open. Run `/wash` again and complete a fresh review and separate choice. Dismissal cannot take back text you have already seen or copied.

### Copy into a fresh chat

Use Up/Down or Page Up/Page Down to scroll the copy view. Select and copy the payload with your normal Pi or terminal controls. Start at `@@WASH RETAINED PI HISTORY (quoted data)`, keep each `@@WASH ROLE` line and its quoted history lines, and include `@@WASH OPERATOR CORRECTION (verbatim)` and the correction through the end. History uses one JSON string per original line (a literal `@` is written as `\u0040`); leave that quoting intact. The correction in this view is verbatim. Do not copy `@@WASH UI` headers or row guides. If you copy in sections, use the row numbers to avoid duplicating or skipping lines.

Paste into a fresh chat's input without sending. Check against the copy view: `S` means join the next row without adding a newline, `L` means keep a real newline, and `E` marks the end with no added newline. Preserve blank lines, including a final empty line if present, and check significant leading and trailing spaces against any padding your terminal copied. Terminal selection can add wraps or trim spaces; if you cannot verify the pasted text, do not send it. Press Esc to close the copy view.

There is no native Pi recovery or continuation: the pasted text does not reopen, clone, or import a session. The shipping bundle contains no publication writer or callable publication path and no automatic cut selector, suggestion/model provider, evaluator, or draft injector. Wash makes no provider request and writes no session, audit, clone, correction, or workspace content.

The installed Pi 1.6.0/macOS candidate smoke checked the displayed handoff and its wrapping, not what a terminal puts on the clipboard. This is separate from the earlier correction-only preview smoke and experimental native-recovery trials. It does not establish native recovery or model quality.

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
