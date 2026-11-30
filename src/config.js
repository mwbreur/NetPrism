/* =============================================================================
 *  HOMELAB TOPOLOGY 3D — THEME, RENDER CONSTANTS & ICON PRESETS
 *  -----------------------------------------------------------------------------
 *  Infrastructure (modems, routers, switches, hubs, services, Uptime Kuma) is
 *  loaded at runtime from `topology.json` (or `/api/topology` in Docker mode)
 *  and editable live through the built-in Admin Panel.
 * ========================================================================== */

export const THEME = {
  bg: '#05070f',
  cyan: '#22d3ee',
  cyanBright: '#67e8f9',
  emerald: '#34d399',
  amber: '#fbbf24',
  red: '#f87171',
  text: '#dbe7ff',
  textDim: '#7f8db3',
  outbound: '#34d399', // "Request out"
  inbound: '#67e8f9', //  "Response back"
};

export const RENDER_CONFIG = {
  panelWidth: 3.6,
  panelHeight: 2.25,
  textureWidth: 1024,
  textureHeight: 640,
  lodMountDistance: 6.5,
  lodUnmountDistance: 11,
  pulsesPerEdge: 2,
};

const DI = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg';
const THESVG = 'https://thesvg.org/icons';

export const ICON_PRESETS = [
  // Network & Security (1 per brand)
  { label: 'Cisco', url: `${THESVG}/cisco/default.svg`, group: 'network' },
  { label: 'Ubiquiti / UniFi', url: `${THESVG}/ubiquiti/default.svg`, group: 'network' },
  { label: 'MikroTik', url: `${THESVG}/mikrotik/default.svg`, group: 'network' },
  { label: 'Juniper', url: 'icons/juniper.svg', group: 'network' },
  { label: 'Netgear', url: `${THESVG}/netgear/default.svg`, group: 'network' },
  { label: 'TP-Link', url: `${THESVG}/tp-link/default.svg`, group: 'network' },
  { label: 'Fortinet', url: `${THESVG}/fortinet/default.svg`, group: 'network' },
  { label: 'pfSense', url: `${THESVG}/pfsense/default.svg`, group: 'network' },
  { label: 'OPNsense', url: `${THESVG}/opnsense/default.svg`, group: 'network' },
  { label: 'Cloudflare', url: `${THESVG}/cloudflare/default.svg`, group: 'network' },
  { label: 'Tailscale', url: `${THESVG}/tailscale/default.svg`, group: 'network' },
  { label: 'WireGuard', url: `${THESVG}/wireguard/default.svg`, group: 'network' },
  { label: 'Nginx', url: `${THESVG}/nginx/default.svg`, group: 'network' },
  { label: 'Nginx Proxy Manager', url: 'icons/nginx-proxy-manager.svg', group: 'network' },
  { label: 'Traefik', url: `${THESVG}/traefik/default.svg`, group: 'network' },
  { label: 'Caddy', url: `${THESVG}/caddy/default.svg`, group: 'network' },
  { label: 'AdGuard', url: `${THESVG}/adguard/default.svg`, group: 'network' },
  { label: 'Pi-hole', url: `${THESVG}/pi-hole/default.svg`, group: 'network' },

  // OS, Hypervisors & Hardware
  { label: 'Microsoft', url: `${THESVG}/microsoft/default.svg`, group: 'os' },
  { label: 'Windows', url: `${THESVG}/windows/default.svg`, group: 'os' },
  { label: 'Ubuntu', url: `${THESVG}/ubuntu/default.svg`, group: 'os' },
  { label: 'Debian', url: `${THESVG}/debian/default.svg`, group: 'os' },
  { label: 'Linux Mint', url: `${THESVG}/linux-mint/default.svg`, group: 'os' },
  { label: 'Fedora', url: `${THESVG}/fedora/default.svg`, group: 'os' },
  { label: 'Arch Linux', url: `${THESVG}/arch-linux/default.svg`, group: 'os' },
  { label: 'Alpine Linux', url: `${THESVG}/alpine-linux/default.svg`, group: 'os' },
  { label: 'NixOS', url: `${THESVG}/nixos/default.svg`, group: 'os' },
  { label: 'Linux', url: `${THESVG}/linux/default.svg`, group: 'os' },
  { label: 'Apple', url: `${THESVG}/apple/default.svg`, group: 'os' },
  { label: 'Proxmox', url: `${THESVG}/proxmox/default.svg`, group: 'os' },
  { label: 'VMware', url: `${THESVG}/vmware/default.svg`, group: 'os' },
  { label: 'Raspberry Pi', url: `${THESVG}/raspberry-pi/default.svg`, group: 'os' },

  // Containers, Storage, Monitoring, IoT & Cameras
  { label: 'Docker', url: `${THESVG}/docker/default.svg`, group: 'apps' },
  { label: 'Kubernetes', url: `${THESVG}/kubernetes/default.svg`, group: 'apps' },
  { label: 'Portainer', url: `${THESVG}/portainer/default.svg`, group: 'apps' },
  { label: 'TrueNAS', url: `${THESVG}/truenas/default.svg`, group: 'apps' },
  { label: 'Synology', url: `${THESVG}/synology/default.svg`, group: 'apps' },
  { label: 'Home Assistant', url: `${THESVG}/home-assistant/default.svg`, group: 'iot' },
  { label: 'Zigbee2MQTT', url: `${DI}/zigbee2mqtt.svg`, group: 'iot' },
  { label: 'ESPHome', url: `${DI}/esphome.svg`, group: 'iot' },
  { label: 'MQTT', url: `${THESVG}/mqtt/default.svg`, group: 'iot' },
  { label: 'Frigate / Cameras', url: `${DI}/frigate.svg`, group: 'iot' },
  { label: 'Nextcloud', url: `${THESVG}/nextcloud/default.svg`, group: 'apps' },
  { label: 'OpenCloud', url: 'icons/opencloud.svg', group: 'apps' },
  { label: 'Mattermost', url: 'icons/mattermost.svg', group: 'apps' },
  { label: 'Uptime Kuma', url: `${THESVG}/uptime-kuma/default.svg`, group: 'apps' },
  { label: 'Grafana', url: `${THESVG}/grafana/default.svg`, group: 'apps' },
  { label: 'Prometheus', url: `${THESVG}/prometheus/default.svg`, group: 'apps' },
  { label: 'Jellyfin', url: `${THESVG}/jellyfin/default.svg`, group: 'apps' },
  { label: 'Plex', url: `${THESVG}/plex/default.svg`, group: 'apps' },

  // Dev, AI & Databases
  { label: 'Next.js', url: `${THESVG}/nextjs/default.svg`, group: 'dev' },
  { label: 'OpenAI', url: `${THESVG}/openai/default.svg`, group: 'dev' },
  { label: 'Anthropic', url: `${THESVG}/anthropic/default.svg`, group: 'dev' },
  { label: 'Ollama', url: `${THESVG}/ollama/default.svg`, group: 'dev' },
  { label: 'GitHub', url: `${THESVG}/github/default.svg`, group: 'dev' },
  { label: 'Gitea', url: `${THESVG}/gitea/default.svg`, group: 'dev' },
  { label: 'GitLab', url: `${THESVG}/gitlab/default.svg`, group: 'dev' },
  { label: 'PostgreSQL', url: `${THESVG}/postgresql/default.svg`, group: 'dev' },
  { label: 'Redis', url: `${THESVG}/redis/default.svg`, group: 'dev' },
  { label: 'Code / Utility', url: 'icons/code.svg', group: 'dev' },
];

export const NODE_ROLES = [
  { id: 'service', label: 'Service / App' },
  { id: 'modem', label: 'Modem' },
  { id: 'router', label: 'Router / Firewall' },
  { id: 'switch', label: 'Network Switch' },
  { id: 'host', label: 'Host / Server' },
  { id: 'ap', label: 'Access Point (Wi-Fi)' },
  { id: 'iot', label: 'IoT / Smart Device' },
  { id: 'camera', label: 'Security Camera / NVR' },
];

export const GROUP_KINDS = [
  { id: 'zone', label: 'Host Hub / Cluster (shared glowing zone)' },
  { id: 'standalone', label: 'Standalone LAN Nodes (individual pedestals)' },
  { id: 'floating', label: 'Floating Utility Nodes' },
];

export const DEFAULT_TOPOLOGY = {
  meta: { title: 'HomeLab Topology', subtitle: '3D Network Map' },
  virtualNodes: [{ id: 'wan', name: 'ISP / WAN', position: [0, 16, -10], color: '#67e8f9' }],
  groups: [
    { id: 'core', name: 'Core Network', ip: '192.168.1.1', kind: 'zone', center: [0, 0, -2], radius: 6.8, color: '#22d3ee', parentNode: 'wan', showHub: false },
  ],
  services: [
    { id: 'router', name: 'Firewall / Router', role: 'router', ip: '192.168.1.1', url: 'https://192.168.1.1', iconUrl: 'icons/pfsense.svg', description: 'Primary gateway router.', group: 'core', parentNode: 'wan', position: [0, 5.5, -2], embed: false },
  ],
  statusConfig: { mode: 'simulated', kumaBaseUrl: '', statusPageSlug: 'homelab', pollIntervalMs: 30000, requestTimeoutMs: 6000, probeDirectUrls: false },
};
