<div align="center">

<img src="docs/netprism-banner.jpg" alt="NetPrism — 3D Network Topology" width="820" />

# 💎 NetPrism

**An interactive, dark-mode cyber/glassmorphic 3D Network Topology & Service Dashboard for your Homelab.**

[![Release](https://img.shields.io/github/v/release/mwbreur/NetPrism?style=flat-square&color=22d3ee)](https://github.com/mwbreur/NetPrism/releases)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-22d3ee?style=flat-square&logo=githubpages&logoColor=white)](https://mwbreur.github.io/NetPrism/)
[![GHCR](https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-34d399?style=flat-square&logo=docker&logoColor=white)](https://github.com/mwbreur/NetPrism/pkgs/container/netprism)
[![CI](https://github.com/mwbreur/NetPrism/actions/workflows/ci.yml/badge.svg)](https://github.com/mwbreur/NetPrism/actions/workflows/ci.yml)
[![Three.js](https://img.shields.io/badge/Three.js-0.188-22d3ee?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-fbbf24?style=flat-square)](LICENSE)

<br />

**[🚀 Try the Live Interactive 3D Demo →](https://mwbreur.github.io/NetPrism/)**

<br />

<img src="docs/demo.gif" alt="NetPrism — Live Interactive Demo" width="760" />

<sub><i>3D orbit &amp; animated traffic pulses · Zoom-in LOD panel · Built-in Admin Topology Editor</i></sub>

<details>
<summary>📸 Static Screenshots (3D Overview &amp; Topology Editor)</summary>
<br />
<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/preview-3d.png" alt="3D Homelab Network Topology Overview" /><br />
      <sub><b>3D Spatial Topology, Hardware Zones &amp; 2D Radar</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/preview-admin.png" alt="Built-in Admin Topology Editor" /><br />
      <sub><b>Built-in Admin Panel, Live Editor &amp; LAN Auto-Scanner</b></sub>
    </td>
  </tr>
</table>
</details>

</div>

---

## ✨ Features

- **Data-Driven 3D Topology:** Visualize your **ISP Modem, Router/Firewall, Switches, Host Hubs (shared glowing hex zones), Standalone LAN Nodes, Access Points, IoT Devices, Security Cameras/NVR, and Self-Hosted Services** in 3D space.
- **Built-in Admin Panel & Live Editor (`⚙ Admin` / `G`):** Add, edit, clone (`⧉`), or delete infrastructure live with zero page reload, **1-click `+ Host` standalone creation**, **Reassign & Delete** for non-empty hubs, **Undo / Redo (`Ctrl+Z` / `Ctrl+Y`, up to 50 steps)**, search **60+ curated 1-per-brand icons** from [thesvg.org](https://thesvg.org/) or **upload local SVG/PNG/WebP/JPG icons** (reusable across nodes with zero CORS), customize zone glow colors, and **Import / Export `topology.json`**.
- **3D Drag-to-Move Layout Mode (`✥ Move 3D` / `M`):** Locked behind Admin auth — grab any host hub or standalone node directly on the 3D floor to reposition it with **2-unit grid snapping** (hold `Alt` for continuous free placement) and automatic cable/radar re-routing. Each drag records a single Undo entry.
- **Foldable Top HUD Bar, Outage Spotlight & 2D Radar:** Host groups start cleanly folded with live health indicator dots and expand on click so large 25+ host labs stay compact and readable. Click **`up` / `slow` / `down`** in the HUD bar to dim healthy nodes and spotlight matching statuses in 3D.
- **Animated Bi-Directional Traffic Pulses:** Glowing 3D spline cables connecting `WAN → Modem → Router → Switch → Host Hubs → Services` with distinct outbound (emerald) and inbound (cyan) pulses that dynamically shift to amber/red on degradation or outage.
- **Live Uptime Kuma Health Integration:** Fetches real-time heartbeats, 24h uptime, and latency sparklines from your Uptime Kuma status page — with a **live Kuma monitor dropdown**, **1-click `⚡ Match Kuma` auto-linking**, automatic **Simulated** fallback, or **`Off`** mode to hide health checks completely.
- **Performance, LOD & Scalable Popout Cards:** Lightweight high-DPI 2D `CanvasTexture` panels in overview mode (60–100+ FPS) that dynamically mount a live interactive `<iframe>` + Control Card when you zoom in. Configure **global (`85%`–`160%`) or per-node popout card sizes** in Admin, or click **`⛶`** in any card header to toggle full-size view on the fly.
- **Dual Camera Navigation, Bookmarks (`1`–`9`) & 2D Radar:** Switch between **Orbit** and **Free-Fly** (`WASD` / arrows + `Q`/`E` + `Shift` boost), save custom **Camera View Bookmarks** in Settings and jump to them with number keys `1`–`9`, or navigate using the top-down **2D Radar Minimap** with live FOV cone.
- **Live Host Telemetry Gauges:** Real-time **CPU, RAM, and Temperature** bars rendered right onto 3D host hubs with clear **`LIVE`** vs. **`SIM`** indicators — configurable directly from **Admin → Settings & JSON** (`local` host picker) or per-hub Glances URLs.
- **Quick-Jump Command Palette (`Ctrl+K` / `/`):** Fuzzy-search any service, host hub, IP, or camera action and fly straight to it.
- **Optional LAN & Docker Auto-Discovery (Docker Mode):** Scans private RFC1918 subnets across 18 common homelab ports *or* reads `/var/run/docker.sock:ro` directly to auto-identify **24+ services** with 1-click import.

---

## 🚀 Deployment Modes (One Repository)

### Option 1: Self-Hosted Docker (Pre-built Multi-Arch `amd64` + `arm64` Image)

Pull the pre-built image directly from GitHub Container Registry (no build needed):

```bash
docker run -d --name NetPrism \
  -p 8080:8080 \
  -v ./data:/data \
  -e ADMIN_PASSWORD="$(openssl rand -hex 32)" \
  ghcr.io/mwbreur/netprism:latest
```

Or use `docker-compose.yml` (supports optional Docker socket discovery and `--profile nginx`):

```bash
git clone https://github.com/mwbreur/NetPrism.git
cd NetPrism

# Generate a strong admin password and store it in the ignored local .env file
printf 'ADMIN_PASSWORD=%s\n' "$(openssl rand -hex 32)" > .env

docker compose up -d
```

Open **`http://localhost:8080`** and click **`⚙ Admin`** to edit your topology or run a LAN scan.

Want the included **Nginx reverse proxy** in front of the app too?

```bash
docker compose --profile nginx up -d
# Available at http://localhost:8088
```

#### Environment Variables (`docker-compose.yml`)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | HTTP listen port |
| `DATA_DIR` | `/data` | Persistent directory storing `topology.json` |
| `ADMIN_PASSWORD` | *(empty; admin locked)* | Set a strong secret in `.env` to enable authenticated edits and LAN scans. Never use a shared/default password. |
| `ALLOW_UNAUTHENTICATED_ADMIN` | `false` | Explicit opt-in to unauthenticated admin on a trusted LAN only; not recommended. |
| `KUMA_BASE_URL` | *(empty)* | Server-side trusted Uptime Kuma origin; its hostname is allowlisted automatically. |
| `KUMA_ALLOWED_HOSTS` | *(empty)* | Comma-separated allowlist of trusted Kuma hostnames |
| `KUMA_ALLOW_PRIVATE` | `false` | Permit RFC1918/ULA addresses only for an allowlisted Kuma host; set `KUMA_BASE_URL` or `KUMA_ALLOWED_HOSTS` as well. |
| `KUMA_CA_CERT` | *(empty)* | Path to a PEM CA certificate for self-signed internal Kuma TLS (TLS verification stays enabled) |
| `DEFAULT_SUBNET` | *(auto-detected)* | Default CIDR pre-filled in the LAN Scanner (auto-detected from the interface's actual netmask) |
| `DISABLE_SCANNER` | `false` | Set to `true` to disable `/api/scan` completely |
| `LOCAL_TELEMETRY_GROUP` | *(empty)* | Hub group ID that should display live local CPU/RAM/temp metrics from the host/container |
| `TELEMETRY_ALLOWED_HOSTS` | *(empty)* | Comma-separated allowlist of trusted Glances hosts for per-hub `telemetryUrl` polling |
| `PUBLIC_TELEMETRY` | `false` | Set to `true` only if anonymous dashboard viewers should receive `GET /api/telemetry` |
| `TELEMETRY_HISTORY_ENABLED` | `false` | Opt-in bounded host telemetry history (`1h`/`24h`/`7d`, persisted to `DATA_DIR/telemetry-history.json`) |
| `ALERT_WEBHOOK_URL` | *(empty)* | Optional server-side Discord or generic JSON webhook URL for deduplicated CPU/RAM/Temp/outage alerts (`ALERT_WEBHOOK_FORMAT=discord\|generic`) |
| `SNMP_ENABLED` | `false` | Opt-in read-only SNMPv3 device & interface monitoring (`DATA_DIR/snmp-devices.json`; credentials stay server-side) |
| `AI_ASSISTANT_ENABLED` | `false` | Opt-in approval-based AI setup assistant (`AI_PROVIDER_URL` e.g. Ollama/llama.cpp OpenAI-compatible URL, `AI_MODEL`, optional `AI_PROVIDER_API_KEY`) |

### 📊 Host Telemetry: Live vs. Simulated vs. Unavailable

Each 3D host hub displays a small **`· LIVE`** or **`· SIM`** indicator next to its IP address so you can always tell whether the CPU/RAM/temperature gauges are real or simulated:

- **Simulated (`· SIM`):** Shown in static/GitHub Pages mode and for any hub in Docker mode that has no live telemetry source configured (or when `/api/telemetry` returns no data for that hub).
- **Live (`· LIVE`):** Enabled in Docker mode by either setting `LOCAL_TELEMETRY_GROUP=<hub-id>` (reads local Linux `/proc` & thermal sensors) or setting a hub's `telemetryUrl` to `local` or a Glances `/api/4/quicklook` endpoint whose host is listed in `TELEMETRY_ALLOWED_HOSTS`.
- **Unavailable / Auth-Gated:** `GET /api/telemetry` requires admin authentication by default (`401` when locked). Unlock the Admin Panel or set `PUBLIC_TELEMETRY=true` on a trusted LAN. If a hub still shows `· SIM`, verify the hub ID matches `LOCAL_TELEMETRY_GROUP`, check that the Glances host is in `TELEMETRY_ALLOWED_HOSTS`, and confirm `/api/telemetry` returns data when signed in.

### 🎨 Custom SVG / PNG Icons & CORS

3D panels render icons onto a WebGL `CanvasTexture` with `crossOrigin = "anonymous"`. Built-in local `icons/*.svg`, [thesvg.org](https://thesvg.org/), and `dashboard-icons` work out of the box. You can also click **`⬆ Upload`** in the node editor to upload any local **SVG, PNG, WebP, or JPG** icon directly — uploaded icons are sanitized/resized into compact `data:image/...` URIs stored in `topology.json`, so they work in both Docker and static hosting with **zero CORS errors**. If you paste an external URL from another host that lacks `Access-Control-Allow-Origin: *` or fails to load, both the 3D panel and the Admin UI gracefully display an amber fallback monogram.

> **Security note on Docker socket discovery:** Mounting `/var/run/docker.sock:ro` only makes the socket *file* read-only — it does **not** restrict Docker Engine API operations and is effectively host-root-equivalent. Docker socket mounting is disabled by default; for production/shared hosts, prefer a restricted read-only Docker socket proxy (e.g. `tecnativa/docker-socket-proxy` with only `CONTAINERS=1` enabled) or use the LAN scanner instead.
>
> **Non-root + direct socket mount (#34):** the container runs as uid 1000, so it can only open the socket when the socket's group permits it. Resolve the socket's gid first (`stat -c %g /var/run/docker.sock`) and list it under `group_add:` on the compose service — or better, use a socket proxy so no group access is needed at all.
>
> **Telemetry privacy:** `GET /api/telemetry` requires admin authentication by default and never exposes host metrics unless a hub is explicitly configured. Set `PUBLIC_TELEMETRY=true` only if you want anonymous dashboard viewers to see live host metrics.

> **Tip:** On Linux hosts, uncomment `network_mode: host` in `docker-compose.yml` if your container needs direct LAN access for scanning.

---

### Option 2: Manual / Static Hosting (GitHub Pages, Nginx, Caddy, Cloudflare Pages)

No backend needed — build and upload `dist/`:

```bash
npm install
npm run build
# Upload the contents of dist/ to any static webserver
```

- Opens with the starter demo topology (`public/topology.json`).
- All edits in **`⚙ Admin`** save automatically to `localStorage`.
- Use **Admin → Settings & JSON → Export JSON** to download your `topology.json` and drop it into `dist/` as the default for all visitors.

---

## 💾 Backup & Upgrading

Everything NetPrism persists in Docker mode lives in the **`./data` directory** you mount
to `/data` — mainly `topology.json`, plus optional telemetry-history / SNMP state files
if you enabled those features. Your admin password and other settings live in your local
`.env` / compose environment, **not** in the image.

**Back up** by copying `./data` (and your `.env` / `docker-compose.yml`) somewhere safe,
or use **Admin → Settings & JSON → Export JSON** to download just the topology. Do this
before upgrading.

**Upgrade** by pulling a newer image and recreating the container — your `./data` volume
and `.env` are untouched:

```bash
docker compose pull
docker compose up -d
docker compose ps        # wait until the container reports (healthy)
```

For a setup you rely on, pin a version tag instead of `latest`
(e.g. `ghcr.io/mwbreur/netprism:v2.2.0` in `docker-compose.yml`) so upgrades happen when
*you* choose. **Roll back** by pinning the previous tag, running `docker compose up -d`
again, and — only if a release note says the data format changed — restoring your
backed-up `./data`.

### Non-root image: one-time `/data` ownership migration

Since **v2.2.0** the container runs as the unprivileged `node` user (uid/gid **1000**)
instead of root. Fresh installs need no action: named volumes inherit `node` ownership
from the image automatically.

If you upgrade from an earlier version with a **bind-mounted `./data`**, that directory
was likely created and written by root inside the old container. The new image detects
this at startup and prints the exact fix instead of failing later on a topology save:

```bash
docker compose down
docker run --rm -v ./data:/data alpine chown -R 1000:1000 /data   # one-time migration
docker compose up -d
```

Until ownership is fixed, NetPrism keeps serving the dashboard read-only (warning mode);
with admin writes enabled (`ADMIN_PASSWORD`) it refuses to start so nothing silently
fails on the first save. Prefer staying root inside the container? Set `user: "0:0"` on
the service in `docker-compose.yml` (opt-out, not recommended).

**First run:** NetPrism opens with the starter demo topology. Click **⚙ Admin**, sign in
with the `ADMIN_PASSWORD` you set, and replace the demo nodes with your own — or import a
`topology.json` you exported elsewhere. If the admin panel says it is locked, no
`ADMIN_PASSWORD` reached the container; check your `.env` / compose environment (admin
writes fail closed by design).

---

## 🎮 Controls

| Input | Action |
|---|---|
| `Drag` / `Right-Drag` / `Scroll` | Orbit, pan, zoom (Orbit mode) |
| `F` | Toggle **Orbit** / **Free-Fly** mode |
| `W A S D` / Arrow keys + `Q` / `E` | Fly horizontally & vertically (`Shift` to boost) |
| `Click` a 3D panel or HUD chip | Focus camera + mount live iframe / Control Card |
| `Esc` / click outside | Exit focus mode & unload iframe |
| `O` | Return to Overview |
| `1` – `9` | Fly to saved **Camera View Bookmarks** *(configured in Admin → Settings)* |
| `Click` `up` / `slow` / `down` | Spotlight matching nodes in 3D (`Esc` to clear) |
| `Ctrl+K` / `/` | Open **Quick-Jump Command Palette** |
| `G` | Toggle **Admin Topology Editor** |
| `Ctrl+Z` / `Ctrl+Y` | **Undo / Redo** topology edits (up to 50 steps; cleared on import/reset) |
| `M` | Toggle **3D Drag Layout Mode** *(admin-gated; hold `Alt` for continuous free placement)* |
| `H` | Collapse / expand Controls overlay |

---

## 🛠️ Local Development

Requires **Node.js 22** for local development (the version CI uses; the published Docker image runs Node 26). See [CONTRIBUTING.md](./CONTRIBUTING.md) for the full contributor workflow.

```bash
npm install

# Frontend dev server (http://localhost:5173)
npm run dev

# Optional: run the zero-dependency Node backend on http://localhost:8080
npm run build && npm start

# Unit & API tests (node:test)
npm test

# Browser E2E tests (Playwright + headless Chromium)
npx playwright install chromium
npm run test:e2e
```

---

## 🔌 Backend REST API (Docker Mode)

| Endpoint | Description |
|---|---|
| `GET /api/info` | Backend capabilities, auth state, and auto-detected LAN subnet |
| `POST /api/auth` | Authenticate with `ADMIN_PASSWORD` → returns `X-Admin-Token` |
| `GET /api/topology` | Fetch persisted `/data/topology.json` |
| `PUT /api/topology` | Save updated topology to disk *(disabled until admin authentication is configured; requires a valid token)* |
| `POST /api/scan` | Scan a private RFC1918 CIDR and fingerprint services *(disabled until admin authentication is configured; requires a valid token)* |
| `GET /api/kuma/*` | Built-in zero-CORS proxy to your configured `statusConfig.kumaBaseUrl` |
| `GET /api/telemetry` | Live host CPU/RAM/temperature telemetry *(admin-authenticated by default; set `PUBLIC_TELEMETRY=true` to share publicly)* |
| `GET /api/telemetry/history` | Optional bounded telemetry history (`?group=<id>&range=1h\|24h\|7d`) with min/max/avg stats *(requires `TELEMETRY_HISTORY_ENABLED=true`)* |
| `GET /api/alerts` | Active & recent host telemetry/outage alerts summary *(admin-authenticated; webhook URL/secrets are never returned)* |
| `GET /api/snmp` | Optional read-only SNMPv3 device & interface metrics *(requires `SNMP_ENABLED=true`; credentials stay server-side)* |
| `GET /api/assistant/status` | Setup diagnostics, provider status, allowlisted actions, and secret-free audit summary *(admin-authenticated)* |
| `POST /api/assistant/ask\|propose\|apply\|rollback` | Optional approval-based AI setup assistant with dry-run SHA-256 `planHash` previews and rollback *(admin-authenticated)* |

---

## 📝 Recent Changes (`v2.2.0`)

Full history: [CHANGELOG.md](./CHANGELOG.md).

- **Non-root container with `/data` migration guard (#34):** the Docker image now runs
  as the unprivileged `node` user (uid/gid 1000); a boot-time check detects legacy
  root-owned volumes and prints the exact one-command migration. See
  [Backup & Upgrading](#-backup--upgrading).
- **CI hardened (#33):** least-privilege workflow permissions, concurrency control, job
  timeouts.
- **Private vulnerability reporting + contributor docs (#35):** SECURITY.md flow verified
  live; CONTRIBUTING/CHANGELOG/SECURITY published with issue & PR templates.
- **Dependency & base-image bumps:** `three` 0.188, Docker base `node:26-alpine`,
  updated GitHub Actions.
- **Security & Reliability Hardening (#23–#26):**
  - Unified SSRF destination validation (`validateOutboundDestination`) for both Uptime Kuma and Glances telemetry — unconditionally blocking loopback, unspecified, link-local/metadata, CGNAT, and multicast IPs even for allowlisted hosts.
  - Bounded & expiring `authAttempts` rate-limit store (configurable `maxEntries` + automatic expiry pruning).
  - Bounded-concurrency Glances telemetry collector with per-host failure isolation.
- **Optional Historical Telemetry & Outage Alerts (#27):** Opt-in bounded history (`1h`/`24h`/`7d`, min/max/avg, atomic Docker-volume persistence) plus deduplicated threshold/outage alerts with cooldowns, recovery notifications, and SSRF-validated Discord/generic webhooks.
- **Optional Read-Only SNMPv3 Monitoring (#28):** Opt-in SNMPv3 provider/adapter layer with bounded concurrency, octet-delta throughput & utilization %, failure isolation, and strict server-side credential stripping.
- **Optional Approval-Based AI Setup Assistant (#29):** Opt-in OpenAI-compatible (Ollama / llama.cpp) assistant + deterministic zero-AI setup diagnostics, curated doc search, secret redaction, strict allowlisted actions, SHA-256 `planHash` + `topologyHash` dry-run previews, audit logging, and one-step rollback.
- **Mobile, Popout Cards & Admin UX:** Portrait mobile popout cards & touch tap tolerance, scalable popout cards (`85%`–`160%`) + `⛶` full-size toggle, local SVG/PNG icon upload & reusable icon library, live Kuma monitor picker + `⚡ Match Kuma` + `Off` mode, 1-click `+ Host` & `⧉` Clone, Reassign & Delete for non-empty hubs, 3D Outage Spotlight, Camera Bookmarks (`1`–`9`), and in-app Host Telemetry settings.

---

## 💛 Support

NetPrism is a hobby project and free to use. If you enjoy it in your homelab and you'd like to help cover the time and hosting behind it, you can [donate via PayPal](https://paypal.me/MichielBreur) — thank you.

💬 **Using NetPrism? I'd love to hear about it.** Say hi, ask a question, share your setup, or suggest an idea in [Discussions](https://github.com/mwbreur/NetPrism/discussions) — it's a hobby project, and hearing from real users is the best motivation there is.

---
## 📄 License

[MIT](LICENSE) · [Contributing](./CONTRIBUTING.md) · [Changelog](./CHANGELOG.md) · [Security policy](./SECURITY.md)
