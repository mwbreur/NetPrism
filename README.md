<div align="center">

<img src="docs/netprism-banner.jpg" alt="NetPrism — 3D Network Topology" width="820" />

# 💎 NetPrism

**An interactive, dark-mode cyber/glassmorphic 3D Network Topology & Service Dashboard for your Homelab.**

[![Release](https://img.shields.io/github/v/release/mwbreur/NetPrism?style=flat-square&color=22d3ee)](https://github.com/mwbreur/NetPrism/releases)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-22d3ee?style=flat-square&logo=githubpages&logoColor=white)](https://mwbreur.github.io/NetPrism/)
[![GHCR](https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-34d399?style=flat-square&logo=docker&logoColor=white)](https://github.com/mwbreur/NetPrism/pkgs/container/netprism)
[![CI](https://github.com/mwbreur/NetPrism/actions/workflows/ci.yml/badge.svg)](https://github.com/mwbreur/NetPrism/actions/workflows/ci.yml)
[![Three.js](https://img.shields.io/badge/Three.js-0.170-22d3ee?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org/)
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
- **Built-in Admin Panel & Live Editor (`⚙ Admin` / `G`):** Add, edit, or delete infrastructure live with zero page reload, **Undo / Redo (`Ctrl+Z` / `Ctrl+Y`, up to 50 steps)**, search **60+ curated 1-per-brand icons** from [thesvg.org](https://thesvg.org/) (plus a custom slug loader with live CORS/error fallback preview), customize zone glow colors, and **Import / Export `topology.json`**.
- **3D Drag-to-Move Layout Mode (`✥ Move 3D` / `M`):** Locked behind Admin auth — grab any host hub or standalone node directly on the 3D floor to reposition it with **2-unit grid snapping** (hold `Alt` for continuous free placement) and automatic cable/radar re-routing. Each drag records a single Undo entry.
- **Foldable Top HUD Bar & 2D Radar:** Host groups start cleanly folded with live health indicator dots and expand on click so large 25+ host labs stay compact and readable.
- **Animated Bi-Directional Traffic Pulses:** Glowing 3D spline cables connecting `WAN → Modem → Router → Switch → Host Hubs → Services` with distinct outbound (emerald) and inbound (cyan) pulses that dynamically shift to amber/red on degradation or outage.
- **Live Uptime Kuma Health Integration:** Fetches real-time heartbeats, 24h uptime, and latency sparklines from your Uptime Kuma status page (with automatic **Simulated** fallback mode and interactive outage simulation).
- **Performance & LOD Panels:** Lightweight high-DPI 2D `CanvasTexture` panels in overview mode (60–100+ FPS) that dynamically mount a live interactive `<iframe>` + Control Card when you zoom in, and unload cleanly on exit.
- **Dual Camera Navigation & 2D Radar:** Switch between **Orbit** and **Free-Fly** (`WASD` / arrows + `Q`/`E` + `Shift` boost), jump to any node from the top HUD bar, and navigate using the top-down **2D Radar Minimap** with live FOV cone.
- **Live Host Telemetry Gauges:** Real-time **CPU, RAM, and Temperature** bars rendered right onto 3D host hubs with clear **`LIVE`** vs. **`SIM`** indicators (via local Linux/Docker metrics or Glances API, with smooth simulation when live telemetry is not configured).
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

### 📊 Host Telemetry: Live vs. Simulated vs. Unavailable

Each 3D host hub displays a small **`· LIVE`** or **`· SIM`** indicator next to its IP address so you can always tell whether the CPU/RAM/temperature gauges are real or simulated:

- **Simulated (`· SIM`):** Shown in static/GitHub Pages mode and for any hub in Docker mode that has no live telemetry source configured (or when `/api/telemetry` returns no data for that hub).
- **Live (`· LIVE`):** Enabled in Docker mode by either setting `LOCAL_TELEMETRY_GROUP=<hub-id>` (reads local Linux `/proc` & thermal sensors) or setting a hub's `telemetryUrl` to `local` or a Glances `/api/4/quicklook` endpoint whose host is listed in `TELEMETRY_ALLOWED_HOSTS`.
- **Unavailable / Auth-Gated:** `GET /api/telemetry` requires admin authentication by default (`401` when locked). Unlock the Admin Panel or set `PUBLIC_TELEMETRY=true` on a trusted LAN. If a hub still shows `· SIM`, verify the hub ID matches `LOCAL_TELEMETRY_GROUP`, check that the Glances host is in `TELEMETRY_ALLOWED_HOSTS`, and confirm `/api/telemetry` returns data when signed in.

### 🎨 Custom SVG / PNG Icons & CORS

3D panels render icons onto a WebGL `CanvasTexture` with `crossOrigin = "anonymous"`. Built-in local `icons/*.svg`, [thesvg.org](https://thesvg.org/), and `dashboard-icons` work out of the box. You can also click **`⬆ Upload`** in the node editor to upload any local **SVG, PNG, WebP, or JPG** icon directly — uploaded icons are sanitized/resized into compact `data:image/...` URIs stored in `topology.json`, so they work in both Docker and static hosting with **zero CORS errors**. If you paste an external URL from another host that lacks `Access-Control-Allow-Origin: *` or fails to load, both the 3D panel and the Admin UI gracefully display an amber fallback monogram.

> **Security note on Docker socket discovery:** Mounting `/var/run/docker.sock:ro` only makes the socket *file* read-only — it does **not** restrict Docker Engine API operations and is effectively host-root-equivalent. Docker socket mounting is disabled by default; for production/shared hosts, prefer a restricted read-only Docker socket proxy (e.g. `tecnativa/docker-socket-proxy` with only `CONTAINERS=1` enabled) or use the LAN scanner instead.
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

## 🎮 Controls

| Input | Action |
|---|---|
| `Drag` / `Right-Drag` / `Scroll` | Orbit, pan, zoom (Orbit mode) |
| `F` | Toggle **Orbit** / **Free-Fly** mode |
| `W A S D` / Arrow keys + `Q` / `E` | Fly horizontally & vertically (`Shift` to boost) |
| `Click` a 3D panel or HUD chip | Focus camera + mount live iframe / Control Card |
| `Esc` / click outside | Exit focus mode & unload iframe |
| `O` | Return to Overview |
| `Ctrl+K` / `/` | Open **Quick-Jump Command Palette** |
| `G` | Toggle **Admin Topology Editor** |
| `Ctrl+Z` / `Ctrl+Y` | **Undo / Redo** topology edits (up to 50 steps; cleared on import/reset) |
| `M` | Toggle **3D Drag Layout Mode** *(admin-gated; hold `Alt` for continuous free placement)* |
| `H` | Collapse / expand Controls overlay |

---

## 🛠️ Local Development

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

---

## 📝 Recent Changes (`v1.3.1`)

- **Undo / Redo (`Ctrl+Z` / `Ctrl+Y`):** Bounded 50-step history for topology edits and 3D drags, with `↶` / `↷` buttons in the Admin Panel and automatic reset on JSON import or demo reset.
- **Move Mode reliability:** Pointer capture + window-level `pointerup` / `pointercancel` / `blur` handling prevents stuck drags when releasing outside the canvas; holding `Alt` performs true continuous free placement.
- **Live vs. Simulated Telemetry clarity:** 3D host hub billboards now display `· LIVE` or `· SIM`, and telemetry polling uses non-overlapping `AbortController` timeouts with generation guards to drop stale responses.
- **Custom SVG icon fallbacks:** Broken or non-CORS icon URLs gracefully render an amber fallback monogram in both 3D panels and the Admin UI, with live preview warnings in the node editor.
- **Playwright Browser E2E CI:** Automated headless Chromium E2E test suite (`npm run test:e2e`) running on every push and PR.

---

## 📄 License

[MIT](LICENSE)
