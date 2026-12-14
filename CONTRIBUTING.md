# Contributing

1. Fork and clone, then `npm install`.
2. Create a branch: `git checkout -b feat/short-description`.
3. Make your change with tests. Changes to merge rules need a case in
   `packages/core/tests/crdt.test.ts`, and the randomised convergence test must keep passing.
4. Run `npm run lint && npm run typecheck && npm test`.
5. Commit with a prefix: `feat:`, `fix:`, `docs:`, `chore:`, `test:` or `perf:`.
6. Open a pull request against `main`. CI must pass.

Significant design changes should come with a new ADR in `docs/adr/`.
