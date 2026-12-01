# Hardening and manual release workflow

Wash distributes a checksummed Claude Code preview skill and Pi extension from a trusted checkout, plus a source-distributed Codex manual-handoff plugin. It is not published as an npm package.

The current unreleased identity is root/Claude/Pi `0.2.0`; Codex remains independently versioned at `0.1.0`. All candidate evidence must bind those identities and their exact distributed files to one immutable candidate SHA. No command, generated file, hosted status, or specialist verdict declares readiness. Only the requester's explicit approval of the manually aggregated Gate 5 evidence can do so.

## Every change

1. Work in a focused branch and classify the risk: runtime safety, private session compatibility, boundary behavior, artifact/distribution, evaluation, or documentation only.
2. Add synthetic regression coverage for behavior changes. Changes to a preview boundary must also test that publication stays disabled and excluded capabilities stay absent.
3. Run `npm run verify` on Node 22 or 24 as a development convenience. It is not the clean-candidate sequence, an aggregate release verifier, or a readiness record.
4. Review changes to CLI behavior, bundle inventories/checksums, evaluation schemas/gates, package identities, and compatibility claims as explicit contract changes.
5. Update the changelog for user-visible behavior. Never weaken a gate merely to make a check pass.

## Manual clean-candidate verification

The later test-engineer step uses a fresh checkout at one exact 40-character candidate SHA. It must have no inherited `node_modules/`, `dist/`, `build/`, copied artifact, personal configuration, or personal session data. Record the full immutable base/head SHAs, ordered commits, changed-file count, and required release-range disposition before accepting evidence.

Before invoking a command, the test engineer or external harness must establish a fresh evidence environment:

- Point `HOME` and all applicable config-home directories, including `XDG_CONFIG_HOME`, to disposable directories outside the repository checkout.
- Select distinct empty disposable npm user and global config files through `NPM_CONFIG_USERCONFIG` and `NPM_CONFIG_GLOBALCONFIG`; do not inherit personal or project-external npm configuration.
- Remove credential, token, authentication, cookie, session, and model/provider variables from the command environment. Record only that scrubbing occurred; never print, export, diff, or log environment values.
- Do not reuse a personal package installation, session directory, configuration file, credential store, or install destination. Required host/package material must use evidence-owned disposable paths.
- Supply the exact Pi `1.6.0` package directory from an isolated disposable installation outside the checkout. A personal Pi installation is not evidence.

These are external harness preconditions, not a repository wrapper. The test engineer or harness must still start, time, and record each existing command as a separate invocation.

Run the following existing commands **separately and in this order**. Do not wrap them in a new repository release command, shell script, command orchestrator, process supervisor, or generated readiness record:

```sh
npm ci --ignore-scripts
npm run format:check
npm run lint
npm run typecheck
npm run typecheck:strict
npm test
npm run eval:fixtures
npm run bundle
npm run bundle:pi
npm run smoke:build-isolation
npm run smoke:skill
node scripts/smoke-claude-preview.mjs
node scripts/smoke-pi.mjs "<INSTALLED_PI_1_6_0_PACKAGE_DIRECTORY>"
node scripts/smoke-codex-handoff.mjs
npm audit --audit-level=high
npm audit --omit=dev --audit-level=high
```

Record one result per invocation: command, start/end time, harness timeout, exit status or signal, OS, Node, npm `10.9.8`, and applicable host version. The Pi command requires the exact installed Pi `1.6.0` package directory on macOS. Run the Codex smoke only when exact Codex `0.172.0` is available; another version is not a substitute. If an exact host, registry result, or required tool is unavailable, record `unavailable` or `blocked`, not a pass.

The commands use synthetic or sanitized data. Do not access personal sessions, private transcripts, personal install destinations, credentials, authenticated providers, or paid/external model evaluation. Do not execute mutable script content from `/tmp`, `/private/tmp`, or another untracked writable location. Reviewed committed tests may create controlled scratch directories internally.

### Exact supported profiles

- **Claude:** Claude Code `2.1.332` on macOS, with accepted user and assistant records carrying `entrypoint: "sdk-cli"` and one linked Darwin environment attachment. The preview is saved-text inspection only.
- **Pi:** exact Pi `1.6.0` on macOS in the documented local offline fullscreen restricted profile. Unsupported or undetectable profiles refuse before Wash saved-session source access.
- **Codex:** plugin `0.1.0`; exact Codex `0.172.0` only for the loopback mechanics smoke. The canned provider is not model-quality evidence.

## Final artifact identity capture

Commands such as `npm run smoke:build-isolation` and `npm run smoke:skill` can build or rebuild artifacts. Capture identity only after the last artifact-changing command and after confirming that the applicable installed smokes exercised those final bytes. Any later rebuild invalidates the affected smoke, inventory, and digest evidence.

### Claude artifact

Inspect `build/skill/wash/bundle.json` and `build/skill/wash/SHA256SUMS`.

- Require artifact kind/name, version `0.2.0`, Node requirement, full candidate `source_commit`, and `source_dirty: false`.
- Enumerate every regular file and reject unexpected, symlink, or non-regular entries.
- Verify `SHA256SUMS` against every other distributed regular file.
- Confirm the inventory excludes legacy publication/finalization, analyzers, model providers, suggestion evaluators, and draft injectors.

### Pi artifact

Inspect `build/pi/bundle.json` and `build/pi/SHA256SUMS`.

- Require version `0.2.0`, profile `pi-1.6.0-macos-operator-tui`, exact Pi peer `1.6.0`, the same candidate `source_commit`, and `source_dirty: false`.
- Enumerate every regular file, reject unexpected or non-regular entries, and verify complete sorted checksum coverage.
- Confirm the inventory contains no publication writer or callable publication path and no suggestion/model/evaluator/draft-injection runtime.

### Codex source distribution

`packages/codex-handoff/` remains source-distributed and intentionally has no generated manifest or checksum file. In the clean checkout, use reviewed standard filesystem and SHA-256 tools to:

1. reject symlinks and non-regular entries;
2. enumerate every distributed regular file recursively;
3. sort repository-relative paths;
4. record a SHA-256 digest for every file; and
5. record the exact command text and tool version in evidence.

The test engineer selects the standard command set available in the approved environment; do not add repository code or generated package metadata for this purpose. Bind plugin version `0.1.0`, the complete inventory/digests, and the same candidate SHA used for Claude and Pi.

## Evidence classification and hosted checks

Classify every result under the non-interchangeable categories and status rules in [compatibility](compatibility.md). Hosted CI and CodeQL are later, separate read-only human inspections of supplied canonical URLs for an authorized open pull request targeting `main`. Use only an already-authorized human browser session. The visible repository, event, base, exact candidate SHA, jobs, steps, and status must match.

Do not use repository code, `gh`, `curl`, an API client, or another automated client for hosted evidence. Do not export or directly use a token, cookie, browser profile, or credential file outside that browser session. Do not scrape pages or use raw HTML, JSON, API responses, or copied page content as release logic. Do not dispatch a workflow; create, update, comment on, approve, close, or merge a pull request; or perform any other remote mutation.

## Evidence log and Gate 5

The orchestrator records only sanitized operational facts in `spec/post-execution-log.md`: full SHAs, versions, repository-relative paths, commands, statuses, timestamps, timeouts, inventories, digests, audit counts, canonical hosted URLs, and reviewer roles. Do not record raw transcripts, correction text, credentials, environment dumps, personal identifiers, personal absolute paths, or raw hosted page copies.

Gate 5 is assembled manually from that log. It preserves all failed, blocked, unavailable, stale, wrong-SHA, and not-run facts and contains no automated `ready` field or computed ship verdict. Security, evaluation, documentation, test, and code-review specialists may report their scoped result, but only the requester can approve readiness. Approval does not automatically merge, tag, publish, deploy, or enable native Pi publication or automatic suggestions.

## Invalidation and rollback

A change to source, lockfile, package metadata, supported-profile claims, builder code, inventory, manifest, checksum, or artifact bytes invalidates the affected evidence. A different candidate SHA, rebuilt artifact, stale audit, or hosted result for another SHA also requires fresh execution or inspection. Mark earlier evidence stale rather than silently rewriting it as passing.

Rollback is manual: stop distributing or referencing the affected digest and return to a previously reviewed artifact/reference. Do not silently replace bytes under the same evidence, auto-migrate existing installs, rely on ignored historical build output, or add a remote kill switch. A source revert is a new candidate and needs fresh evidence.

## Dependency and repository controls

Keep npm tools exactly versioned and commit `package-lock.json`. Run both audit commands above; require zero high/critical findings in the full graph and zero production vulnerabilities, while reporting remaining lower-severity findings accurately. Registry data is time-dependent.

GitHub Actions remain pinned to full commit SHAs. CI covers Node 22 and 24 on Ubuntu, macOS, and Windows with a 20-minute job timeout; the macOS/Node 24 job includes the installed Claude and Pi smoke steps. That matrix does not itself prove installed-host support, CodeQL status, artifact identity, or readiness.

Repository settings such as protected branches, required reviews, CodeQL, secret scanning, and protected release tags remain administrator-controlled and must be reviewed separately.
