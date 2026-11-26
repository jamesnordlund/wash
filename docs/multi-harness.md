# Wash for Pi and Codex

Pi publication is implemented and under release review. Use disposable sessions first. The installed extension currently accepts **Pi 1.6.0** only; the exercised host is macOS. The Claude Code skill, options, resume instructions, and manifest v0.3 are unchanged.

## Build and install Pi from a trusted checkout

```sh
npm ci --ignore-scripts
npm run bundle:pi
pi install /absolute/path/to/Wash/build/pi
```

Keep the built directory in place, or copy it to a durable path before installing. A local Pi package is loaded from its installed path; it isn't copied by `pi install`. The separate Claude bundle command cleans `build/`, so build Pi again if that command removed it. Wash is not published to a registry. Remove the extension with `pi remove /absolute/path/to/Wash/build/pi` using the same path you installed.

## Review and resume

Run `/wash` in an idle interactive Pi session with a persisted source. Wash binds the current session and active branch, not the newest session on disk. The default analyzer asks before sending short, redacted transcript excerpts to your configured Pi chat model. This is a separate tool-free classification request, not a turn in the live session. Redaction is best effort; don't send sensitive sessions unless the configured provider is appropriate. The analyzer reports its actual backend, including any offline fallback. It does not call Claude.

- `/wash --heuristics-only` performs offline automatic scoring.
- `/wash --entry ID` selects an explicit legal Pi entry without calling the model. IDs are Pi branch entries, not Claude turn numbers.

Review the source, revision, last retained entry, and exact final message. You can keep, edit, or drop proposed claims before the final approval. A small terminal or unsafe-to-display text can cause review to stop. Escape or **Cancel Wash** publishes nothing. A source revision change requires a fresh review.

Wash reopens the candidate privately with Pi's session loader and checks the retained branch and effective context (including compaction and context edits) plus the exact final user message. Unsupported or ambiguous cuts fail closed. When the verified clone and audit are committed, the command prints `pi --session <clone-id>`. For a source opened with a custom `--session-dir`, resume from the same workspace with that same session directory. Wash never switches or writes to your source session.

Pi's JSON audit uses [`wash-audit` v1](../schemas/wash-audit.v1.schema.json), separate from Claude's v0.3 manifest. It lives under `wash-audits/` inside Pi's agent directory (`~/.pi/agent` by default) and contains the source and clone IDs, revision, cut, digests, and claim provenance—not the whole transcript or corrective message. The clone and the audit are separate filesystem operations: Wash withholds the resume instruction until both succeed and tries to remove its own clone on audit failure. A process or machine crash between those operations is not an atomic rollback. Never treat a candidate with no matching success audit as a completed wash. Publication also needs a filesystem that supports same-filesystem hard links.

## Verification and remaining limits

```sh
node scripts/smoke-pi.mjs /absolute/path/to/pi-coding-agent
node scripts/evaluate-multi-harness.mjs
```

The POSIX terminal smoke uses Pi 1.6.0, Python 3, a disposable agent directory, and a loopback provider. It tests cancellation, failed audit rollback, successful installed publication, and resume by ID with loader-level context and audit comparisons. The local evaluator covers clean, known-correction, and repeated-failure fixtures with a scripted classifier and the real offline heuristic, separately. This does not establish hosted model quality or cross-harness model parity.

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

A disposable Codex 0.171.0 clone resumed in the ordinary terminal and delivered the retained context and exact corrective user item to a loopback provider. That is integration evidence, not a per-candidate verifier. Wash has not established trusted source selection and human-only approval from the installed skill, independent loader verification through a supported interface, or the planned tool-free analyzer. No Codex publication command ships. If those gaps are closed, the approved visibility exception allows a candidate to appear in Codex listings only after human approval, but before Wash completes verification. Wash would withhold the resume instruction until verification and report unconfirmed archival on failure. It will not edit Codex's private rollout files.
