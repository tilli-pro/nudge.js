# Changesets

Run `pnpm exec changeset` on every pull request that changes the published package. The package follows
semantic versioning from 1.0.0:

- `major` for a breaking change: a removed or renamed export, a narrower input, a result or an error that
  changes for a call that already worked, a different `code` or `retryable` for the same answer. Its summary
  carries a migration note that says what a caller changes.
- `minor` for an addition: a new operation, option, field or export that no existing caller has to handle.
- `patch` for a fix that changes no type and no documented behaviour.

Write the summary for a caller of the package: what the SDK does now and what they see. It goes into
`CHANGELOG.md` as written. The Release workflow opens the version pull request from the pending changesets;
merging that pull request publishes.
