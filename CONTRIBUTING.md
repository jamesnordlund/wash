# Contributing

Wash operates on private, vendor-internal session data, so changes are reviewed with a fail-closed bias. Start with an issue for changes to the session adapter, boundary semantics, manifest contract, or installation model.

## Development

Use Node 22 or 24 and the locked npm toolchain:

```bash
npm ci --ignore-scripts
npm run verify
```

Add synthetic or thoroughly sanitized fixtures. Never commit a real transcript, credential, unredacted manifest, local Claude settings, or generated `.claude/washes/` content. Tests must cover both the successful path and the failure-before-publication path for transcript mutations.

User-visible changes belong under `[Unreleased]` in `CHANGELOG.md`. Changes to the CLI surface, manifest, evaluation schema, skill bundle, or compatibility matrix must update the corresponding contract and documentation in the same pull request.

## Pull requests

Keep changes focused and explain safety impact, rollback behavior, and compatibility assumptions. `npm run verify` must pass on Node 22 and 24. A real resume canary consumes account usage and is never required without explicit maintainer coordination.
