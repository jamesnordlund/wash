# Wash for Pi and Codex

Pi has native `/wash`: it reviews, verifies, and publishes a corrected session clone you can resume. The extension is available from a trusted checkout and accepts **Pi 1.6.0** only. The installed Wash lifecycle was tested on macOS; see the [compatibility matrix](compatibility.md) for upstream platform evidence and what it does not cover. Codex currently has an optional manual handoff, not a clone workflow. Begin with disposable sessions.

## Build and install Pi from a trusted checkout

```sh
npm ci --ignore-scripts
npm run bundle:pi
pi install /absolute/path/to/Wash/build/pi
```

Keep the built directory in place, or copy it to a durable path before installing. A local Pi package is loaded from its installed path; `pi install` does not copy it. `npm run verify` and the Claude bundle both clean `build/`, so run those first or install the Pi bundle from outside `build/`. Wash is not published to a registry. Remove the extension with `pi remove /absolute/path/to/Wash/build/pi`, using the same path you installed.

## Review and resume

Run `/wash` in an idle interactive Pi session with a persisted source. Wash binds the current session and active branch, not the newest session on disk. The default analyzer asks before sending short, redacted transcript excerpts to your configured Pi chat model. This is a separate tool-free classification request, not a turn in the live session. Redaction is best effort; don't send sensitive sessions unless the configured provider is appropriate. The analyzer reports its actual backend, including any offline fallback. It does not call Claude.

- `/wash --heuristics-only` performs offline automatic scoring.
- `/wash --entry ID` selects an explicit legal Pi entry without calling the model. IDs are Pi branch entries, not Claude turn numbers.

Review the source, revision, last retained entry, and exact final message. You can keep, edit, or drop proposed claims before the final approval. A small terminal or unsafe-to-display text can cause review to stop. Escape or **Cancel Wash** publishes nothing. A source revision change requires a fresh review.

Wash reopens the candidate privately with Pi's session loader and checks the retained branch and effective context (including compaction and context edits) plus the exact final user message. Unsupported or ambiguous cuts fail closed. When the verified clone and audit are committed, the command prints `pi --session <clone-id>`. For a source opened with a custom `--session-dir`, resume from the same workspace with that same session directory. Wash never switches or writes to your source session.

Pi's JSON audit uses [`wash-audit` v1](../schemas/wash-audit.v1.schema.json), separate from Claude's v0.3 manifest. It lives under `wash-audits/` inside Pi's agent directory (`~/.pi/agent` by default) and contains the source and clone IDs, revision, cut, digests, and claim provenance—not the whole transcript or corrective message. The clone and the audit are separate filesystem operations: Wash withholds the resume instruction until both succeed and tries to remove its own clone on audit failure. A process or machine crash between those operations is not an atomic rollback. Never treat a candidate with no matching success audit as a completed wash. Publication requires same-filesystem hard links. Keep the session and agent directories private; POSIX mode bits do not establish Windows ACL privacy.

## Verification and remaining limits

```sh
node scripts/smoke-pi.mjs /absolute/path/to/pi-coding-agent
node scripts/evaluate-multi-harness.mjs
```

The smoke was run on arm64 macOS 26.7.3 with Node 24.11.1 and Pi 1.6.0. It uses Python 3, a disposable agent directory, and a loopback provider. The installed terminal checks cover cancellation, audit failure rollback, publication, and normal resume by ID. Separate built-bundle checks compare the complete review preview to the loaded correction and audit, refuse a stale approval, and exercise the version guard with a simulated mismatched SDK. The local evaluator covers clean, known-correction, and repeated-failure fixtures with a scripted classifier and the offline heuristic. Earlier synthetic tests of the configured Pi model passed 3/3 initial and 6/6 held-out cases without fallback for that configuration; these small sets do not establish broader model quality or parity.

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
