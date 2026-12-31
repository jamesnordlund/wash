# Contributing

Wash operates on private session data. Start with an issue for changes to host integration, cut semantics, recovery contracts or distribution. Prefer refusing an ambiguous operation to guessing.

## Development

Use a current Node 22 or 24 and npm 10.9.8 in the checkout root:

```bash
npm ci --ignore-scripts
npm run verify
```

Use synthetic or thoroughly sanitized fixtures. Never commit real transcripts, credentials, private output, corrections, session artifacts, unredacted manifests or local host settings. Test successful recovery, refusal before mutation and failures after fork or send, including protection against duplicate submission.

Put user-visible changes under `[Unreleased]` in `CHANGELOG.md`. Update affected CLI, extension, distribution, evaluation schema and compatibility contracts and docs in the same pull request.

## Pull requests

Keep changes focused and explain safety impact, rollback behavior, and compatibility assumptions. `npm run verify` must pass on Node 22 and 24. Follow the [manual workflow](docs/hardening-workflow.md) for candidate evidence. Real account checks can consume usage and require explicit maintainer coordination.
