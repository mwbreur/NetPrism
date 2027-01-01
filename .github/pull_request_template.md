## Summary
<!-- What does this PR change, and why? Link the issue it addresses, e.g. Refs #123. -->

## Verification
- [ ] `npm test` passes
- [ ] `npm run build` passes
- [ ] `npm run test:e2e` passes (required for `src/` / UI changes)
- [ ] Screenshots attached for UI changes (demo data only — no real topology, passwords or tokens)

## Checklist
- [ ] No secrets or personal network data committed (`.env`, real `topology.json`, API keys)
- [ ] Auth / SSRF / scanner / Docker-socket changes include tests and fail closed
- [ ] `CHANGELOG.md` **Unreleased** updated for user-visible changes
- [ ] README updated if behaviour, env vars or deployment steps changed
