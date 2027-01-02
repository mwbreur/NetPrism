# Contributing to NetPrism

Thanks for helping improve NetPrism. It is a small, hobbyist-maintained project, so the
process is deliberately light: branch, pull request, green CI.

## Ground rules

1. **Never push directly to `main`.** Create a branch (e.g. `fix/scanner-timeout` or
   `feat/camera-bookmarks`) and open a pull request.
2. **Never commit secrets or personal data.** No `.env` files, admin passwords, real
   `topology.json` files with your LAN layout, hostnames/IPs of real networks, or API keys.
   Use the starter demo topology for screenshots and tests.
3. **Wait for green CI** (unit/API tests, build, Playwright E2E) before merging.
4. **Security-sensitive areas need tests.** Changes touching `server/` authentication,
   the SSRF allowlists (`validateOutboundDestination`, Kuma/Glances/telemetry proxies),
   the LAN scanner, or Docker-socket discovery must come with tests in
   `tests/server.test.js` / `tests/scanner.test.js` covering the blocked/allowed cases.
   When in doubt, fail closed — that is the existing default everywhere (for example,
   admin writes stay disabled until `ADMIN_PASSWORD` is set).
5. **Report vulnerabilities privately**, not as a public issue — see [SECURITY.md](./SECURITY.md).
6. **Questions and ideas** belong in
   [Discussions](https://github.com/mwbreur/NetPrism/discussions) (Q&A for
   help, Ideas for suggestions, Show and tell for your setup); issues are
   for confirmed bugs and agreed work.
7. **Be kind.** Everyone taking part is expected to follow the
   [Code of Conduct](./CODE_OF_CONDUCT.md). Review is best-effort
   spare-time work, so a reply may take a while.

## Local development

Requirements: **Node.js 22** (the version CI uses; the published Docker image runs Node 26) and npm.
Docker is only needed if you want to test the container image itself.

```bash
npm ci

# Frontend dev server with hot reload → http://localhost:5173
npm run dev

# Full app (built frontend + zero-dependency Node backend) → http://localhost:8080
npm run build && npm start
```

To try the admin panel locally, set an admin password for the backend process, e.g.
`ADMIN_PASSWORD='choose-a-local-password' npm start`. Without it the admin panel is
locked on purpose (fail-closed); `ALLOW_UNAUTHENTICATED_ADMIN=true` exists for trusted
LANs only and should never be used in a bug report reproduction shared publicly.

## Tests

```bash
npm test                                   # unit & API tests (node:test)
npx playwright install chromium            # once, for the browser tests
npm run test:e2e                           # Playwright E2E (headless Chromium)
npm run build                              # production build must stay green
```

Please run `npm test` and `npm run build` before opening a PR; run the E2E suite too
when you touch the 3D scene, admin editor, or anything in `src/`.

## Pull requests

- Keep PRs focused: one fix or feature per PR.
- Describe what changed, why, and how you verified it (commands run, screenshots for UI
  changes using demo data).
- Update `CHANGELOG.md` under **Unreleased** for user-visible changes, and the README
  when behaviour, environment variables or deployment steps change.
- Match the existing code style; there is no formatter/linter gate, so consistency with
  the surrounding file is what counts.

## Releases

Releases are tagged `vX.Y.Z`; the tag must match `version` in `package.json` (CI checks
this). Move the CHANGELOG **Unreleased** entries under the new version heading when
tagging, and prefer pinning a version tag over `latest` in production compose files.
