## Summary

Describe the user-visible or internal change.

## Validation

- [ ] `npm ci --ignore-scripts` and `npm run verify` on Node 22 and 24
- [ ] New behavior has tests or a documented reason it cannot be tested
- [ ] Affected CLI, extension, build, evaluation and compatibility contracts were reviewed
- [ ] Host checks and limitations are distinguished from offline evidence
- [ ] No private transcript, correction, credential, manifest or session artifact is included
- [ ] `CHANGELOG.md` is updated for user-visible changes

## Risk

Describe session safety, permissions, partial failure, compatibility, migration and backout.
