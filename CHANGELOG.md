# Changelog

All notable changes to NetPrism are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning is semantic.

> This file was seeded in January 2027 from the README "Recent Changes" section, so it
> starts at v2.1.0. Earlier history lives in the
> [GitHub releases](https://github.com/mwbreur/NetPrism/releases).

## [Unreleased]

### Added

- `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1, linked from
  CONTRIBUTING) and an issue-template config linking private security
  reporting and Discussions. CONTRIBUTING now points questions at
  Discussions and notes the spare-time review pace.

### Fixed

- README Three.js badge (0.170 → 0.188) and Node version claims (CI/dev
  Node 22, Docker image Node 26) brought back in line with v2.2.0;
  `package.json` now declares the MIT license.
- SECURITY.md supported-version table and the bug-report template example
  still said v2.1.0; both now say v2.2.0. README install commands use
  `npm ci` (the committed lockfile) instead of `npm install`.

## [2.2.0] - 2027-01-02

### Added

- `CONTRIBUTING.md`, `CHANGELOG.md` and `SECURITY.md`, plus issue/PR templates (#35).
- Discussion templates (Q&A, Ideas, Show and tell, General) with a README
  invitation, and a PayPal donation link in the README Support section.
- README "Backup & upgrading" section: what to back up (`./data`), pinning an image
  version, and how to roll back.

### Changed

- **The container now runs as the unprivileged `node` user (uid/gid 1000) (#34).** The
  runtime stage pre-chowns `/data` so fresh volumes work out of the box. Existing
  root-owned bind mounts are detected by a boot-time writability check that prints the
  exact one-command migration (`docker run --rm -v ./data:/data alpine chown -R
  1000:1000 /data`): it warns and keeps serving read-only, or refuses to start when
  admin writes are configured — instead of failing opaquely on the first topology save.
  Docker-socket discovery docs now cover `group_add` for direct socket mounts; see
  README § Backup & Upgrading → "Non-root image: one-time `/data` ownership migration".
- **Dependencies & actions bumped:** `three` 0.170.0 → 0.188.0 (#41), Docker base
  `node:22-alpine` → `node:26-alpine` (#36), `docker/login-action` 3 → 4 (#39),
  `actions/deploy-pages` 4 → 5 (#37), `actions/checkout` 4 → 7 (#38),
  `vite` 6.4.6 → 8.4.6 (#42) and `playwright` 1.65.1 → 1.66.1 (#40).
  Verified before merging: clean Vite build,
  headless-Chromium render of the 3D canvas with zero JS errors on three 0.188,
  and the image builds and boots on Node 26.

## [2.1.0]

### Added

- **Optional historical telemetry & outage alerts (#27):** opt-in bounded history
  (`1h`/`24h`/`7d`, min/max/avg, atomic Docker-volume persistence) plus deduplicated
  threshold/outage alerts with cooldowns, recovery notifications, and SSRF-validated
  Discord/generic webhooks.
- **Optional read-only SNMPv3 monitoring (#28):** opt-in SNMPv3 provider/adapter layer
  with bounded concurrency, octet-delta throughput & utilization %, failure isolation,
  and strict server-side credential stripping.
- **Optional approval-based AI setup assistant (#29):** opt-in OpenAI-compatible
  (Ollama / llama.cpp) assistant + deterministic zero-AI setup diagnostics, curated doc
  search, secret redaction, strict allowlisted actions, SHA-256 `planHash` +
  `topologyHash` dry-run previews, audit logging, and one-step rollback.

### Changed

- **Mobile, popout cards & admin UX:** portrait mobile popout cards & touch tap
  tolerance, scalable popout cards (`85%`–`160%`) + `⛶` full-size toggle, local
  SVG/PNG icon upload & reusable icon library, live Kuma monitor picker +
  `⚡ Match Kuma` + `Off` mode, 1-click `+ Host` & `⧉` Clone, Reassign & Delete for
  non-empty hubs, 3D Outage Spotlight, Camera Bookmarks (`1`–`9`), and in-app Host
  Telemetry settings.

### Security

- **Security & reliability hardening (#23–#26):** unified SSRF destination validation
  (`validateOutboundDestination`) for both Uptime Kuma and Glances telemetry —
  unconditionally blocking loopback, unspecified, link-local/metadata, CGNAT, and
  multicast IPs even for allowlisted hosts; bounded & expiring `authAttempts`
  rate-limit store (configurable `maxEntries` + automatic expiry pruning);
  bounded-concurrency Glances telemetry collector with per-host failure isolation.
