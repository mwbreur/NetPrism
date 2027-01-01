# Security Policy

NetPrism has an admin panel, an SSRF-sensitive proxy, a LAN scanner and optional
Docker-socket discovery, so security reports should not be filed as public issues.

## Reporting a vulnerability

Please report privately through GitHub:

1. Go to the repository's **Security** tab.
2. Choose **Report a vulnerability** (GitHub private vulnerability reporting):
   <https://github.com/mwbreur/NetPrism/security/advisories/new>

If that button is not available, open a regular issue that says only "I have a security
report — please enable private vulnerability reporting or tell me where to send it",
without any technical details, and wait for a private channel.

Please include:

- the NetPrism version or image tag, and the deployment mode (Docker, static hosting,
  reverse proxy);
- which optional features were enabled (LAN scanner, Docker socket, Kuma proxy,
  telemetry, SNMP, AI assistant) — never include real passwords, tokens, webhook URLs
  or your real topology;
- a clear description, impact, and steps to reproduce against your own install.

Please do **not** test against other people's installations or networks, and please
allow a fix to be released before disclosing publicly (coordinated disclosure).

## Supported versions

| Version | Supported |
|---|---|
| Latest release (currently `v2.1.0`) and `main` | ✅ |
| Older releases | ❌ — please upgrade first, then re-check |

Fixes land on `main` and in a new release/image tag; there are no backported patches.

## Scope

In scope, for example:

- admin authentication bypass, token handling, or rate-limit bypass;
- SSRF through the Kuma/Glances/telemetry proxies or webhook/alert paths despite the
  allowlists;
- the LAN scanner or Docker discovery being reachable without admin authentication,
  or scanning beyond what an authenticated admin asked for;
- stored XSS or script injection via topology data, icons, or imported JSON;
- leaking secrets (admin password, SNMP credentials, API keys, webhook URLs) through
  API responses, logs or exports.

Out of scope — powerful by design, and documented as such:

- mounting `/var/run/docker.sock` (even `:ro`) is host-root-equivalent; only enable it
  on hosts you fully trust, or use a restricted socket proxy;
- `ALLOW_UNAUTHENTICATED_ADMIN=true` and `PUBLIC_TELEMETRY=true` deliberately relax
  authentication on trusted LANs;
- an authenticated admin scanning their own LAN or importing their own topology;
- misconfiguration of your own deployment (publishing the dashboard to the internet
  without TLS/auth in front of it, weak `ADMIN_PASSWORD`, …);
- vulnerabilities in third-party dependencies that are already public (Dependabot
  tracks those), unless NetPrism uses the dependency in an exploitable way;
- volumetric denial of service, social engineering, or physical access.

## What to expect

NetPrism is maintained by a hobbyist in spare time, so timelines are best-effort:

- acknowledgement of a private report within about **7 days**;
- an initial assessment after that, fixes prioritised by severity;
- a new release with a CHANGELOG entry once a fix ships, and credit if you want it.

There is no bug-bounty programme.
