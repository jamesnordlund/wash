# Hardening and manual release workflow

Wash runs from a trusted checkout, not an npm release. The root and Pi packages share one unreleased `0.3.1` identity. Bind source, final files, host profiles and results to one immutable candidate. Only the requester can approve readiness after manual review; no command, generated file or hosted result does that.

## Every change

1. Work in a focused branch and classify the risk: runtime safety, private session compatibility, boundary behavior, artifact/distribution, evaluation, or documentation only.
2. Add synthetic regression coverage for behavior changes. For recovery changes cover cancellation, refusal before mutation and partial failure after fork or send.
3. Require a locked `npm ci --ignore-scripts` and `npm run verify` on both Node 22 and 24. This is not a substitute for the separate candidate checks below.
4. Review changes to CLI and extension behavior, build inventories, evaluation schemas/gates, package identities, and compatibility claims as explicit contract changes.
5. Update the changelog for user-visible behavior. Never weaken a gate merely to make a check pass.

## Manual clean-candidate verification

Use a fresh checkout at one exact 40-character candidate SHA. It must have no inherited `node_modules/`, `dist/`, `build/`, copied artifact, personal configuration, or personal session data. Record the full immutable base/head SHAs, ordered commits, changed-file count, additions and deletions separate from lockfile and generated churn, and the disposition of any local-only commits before accepting evidence.

Before invoking a command, the test engineer or external harness must establish a fresh evidence environment:

- Point `HOME` and all applicable config-home directories, including `XDG_CONFIG_HOME`, to disposable directories outside the repository checkout.
- Select distinct empty disposable npm user and global config files through `NPM_CONFIG_USERCONFIG` and `NPM_CONFIG_GLOBALCONFIG`; do not inherit personal or project-external npm configuration.
- Remove credential, token, authentication, cookie, session, and model/provider variables from the command environment. Record only that scrubbing occurred; never print, export, diff, or log environment values.
- Do not reuse a personal package installation, session directory, configuration file, credential store, or install destination. Required host/package material must use evidence-owned disposable paths.
- On macOS with Node 24, set `PI_PACKAGE` to the absolute `node_modules/@earendil-works/pi-coding-agent` package directory of an isolated Pi 1.10.0 installation outside the checkout. Follow the [CI isolation steps](../.github/workflows/ci.yml). A personal Pi installation is not evidence.

These are external harness preconditions, not a repository wrapper. The test engineer or harness must still start, time, and record each existing command as a separate invocation.

Run the following existing commands **separately and in this order**. Do not wrap them in a new repository release command, shell script, command orchestrator, process supervisor, or generated readiness record:

```sh
npm ci --ignore-scripts
npm run build
npm run format:check
npm run lint
npm run typecheck
npm run typecheck:strict
npm test
npm run eval:fixtures
npm run smoke:build-isolation
node scripts/smoke-pi.mjs "$PI_PACKAGE"
npm audit --audit-level=high
npm audit --omit=dev --audit-level=high
```

Record one result per invocation: command, start/end time, harness timeout, exit status or signal, OS, Node, npm `10.9.8`, and applicable host version. Run the Pi command on macOS/Node 24 with CI's fixed Pi 1.10.0 sample. The smoke accepts stable SDK and TUI versions `>=1.10.0 <2.0.0` independently, checks the loaded SDK version against the installed one and reports it on success. The portable smoke checks the build and offline Claude and Codex refusals. If an exact host, registry result, or required tool is unavailable, record `unavailable` or `blocked`, not a pass.

The commands use synthetic or sanitized data. Do not access personal sessions, private transcripts, personal install destinations, credentials, authenticated providers, or paid/external model evaluation. Do not execute mutable script content from `/tmp`, `/private/tmp`, or another untracked writable location. Reviewed committed tests may create controlled scratch directories internally.

### Native checks

Keep [exact host evidence](compatibility.md) separate from CI. For each affected host use the [documented entry point](../README.md#choose-a-source) in a real interactive terminal with a disposable workspace and synthetic local provider. Prepare A/B/C and later discussion with a completed tool call and result in B. Keep B, check that C is first omitted and confirm an option-leading multiline Unicode correction D once. Check for exact automatic submission without Enter, a completed reply, then interactive E **in the same session**. Separately check a harmless native approval offer and cancellation without granting access.

- **Pi:** Check cuts after edits and compaction, intact tool pairs in the restored context, the replacement session, veto and failed switch.
- **Claude:** Check the final answer fragment, earlier cuts before unfinished tails and interactive prompt fidelity. Sessions interrupted during tool use remain unsupported.
- **Codex:** Check completed answers after failures or interruptions. Set an active goal after B. Verify deferral at creation, child-only clear, explicit goal absence and clean App Server shutdown before native resume. Check for no work before D and no redirection through E under existing permissions.

Independently reopen the verified fork and original natively. Check intact A/B with the tool pair, no C or discussion, exact D once next and E on the fork. Compare the original (including its goal), workspace and Git. Account for observable secondary provider requests; count turns from history, not requests.

Exercise cancellation, stale and unsafe cuts, compaction and interrupted delivery. Record startup, account, billing or trust barriers without bypassing them. A launch, argument capture, prefilled text, print mode or exit status can't prove interactive delivery. Follow [recovery limits](limitations.md#after-a-stop-or-interruption) if anything is uncertain. Never resubmit to obtain evidence.

## Final artifact identity capture

After the last build, confirm the smokes exercised the final bytes. Check the clean candidate SHA, matching Wash versions in the root package, lockfile, Pi package and Codex `clientInfo`, exact dependency pins, `^1.10.0` for both Pi peers, and all runtime files: the checkout's package metadata and lock, `packages/pi/` and emitted `dist/`. Verify the [shipping inventory](../scripts/smoke-build-isolation.mjs) and imports exclude offline analysis, evaluation, suggestions and legacy session writers. Don't include `build/evaluation/` as a runtime dependency.

Use reviewed standard filesystem and SHA-256 tools. Reject unexpected files, symlinks and non-regular entries; enumerate every distributed regular file recursively, sort repository-relative paths and record a digest per file, command text and tool version. Don't add generated manifests or a repository helper. A rebuild invalidates affected smoke, inventory and digest results.

## Evidence classification and hosted checks

Classify every result under the non-interchangeable categories and status rules in [compatibility](compatibility.md). Hosted CI and CodeQL are later, separate read-only human inspections of supplied canonical URLs for an authorized open pull request targeting `main`. Use only an already-authorized human browser session. The visible repository, event, base, exact candidate SHA, jobs, steps, and status must match.

Do not use repository code, `gh`, `curl`, an API client, or another automated client for hosted evidence. Do not export or directly use a token, cookie, browser profile, or credential file outside that browser session. Do not scrape pages or use raw HTML, JSON, API responses, or copied page content as release logic. Do not dispatch a workflow; create, update, comment on, approve, close, or merge a pull request; or perform any other remote mutation.

## Evidence and approval

Keep only sanitized operational facts in the manual evidence log: full SHAs, versions, repository-relative paths, commands, statuses, timestamps, timeouts, inventories, digests, audit counts, canonical hosted URLs and review roles. Exclude transcripts, corrections, credentials, environment dumps, personal identifiers, private paths and hosted page copies.

Preserve failures, blocked, unavailable, stale, wrong-SHA and unrun results. No automated readiness field or computed verdict. Requester approval alone does not authorize a push, pull request, merge, tag, publication, deployment or automatic suggestions.

## Invalidation and rollback

A change to source, lockfile, package metadata, host claims, build code, inventory, digest, or artifact bytes invalidates the affected evidence. A different candidate SHA, rebuilt artifact, stale audit, or hosted result for another SHA also requires fresh execution or inspection. Mark earlier evidence stale rather than silently rewriting it as passing.

Backout is manual: stop invoking and distributing the affected revision, unload the Pi extension and withdraw references to the affected digests. Native forks survive; disabling Wash doesn't undo agent actions. Do not silently replace bytes under the same evidence, auto-migrate existing installs, rely on ignored historical build output, or add a remote kill switch. A source revert is a new candidate and needs fresh evidence.

## Dependency and repository controls

Keep npm tools exactly versioned and commit `package-lock.json`. Run both audit commands above; require zero high/critical findings in the full graph and zero production vulnerabilities, while reporting remaining lower-severity findings accurately. Registry data is time-dependent.

GitHub Actions remain pinned to full commit SHAs. CI covers Node 22 and 24 on Ubuntu, macOS, and Windows with a 20-minute job timeout; the macOS/Node 24 job adds the isolated Pi smoke. That matrix does not itself prove installed-host support, CodeQL status, artifact identity, or readiness.

Repository settings such as protected branches, required reviews, CodeQL, secret scanning, and protected release tags remain administrator-controlled and must be reviewed separately.
