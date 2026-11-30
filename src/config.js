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

export const ICON_PRESETS = [
  { label: 'pfSense / Firewall', url: 'icons/pfsense.svg' },
  { label: 'OPNsense', url: `${DI}/opnsense.svg` },
  { label: 'Juniper / Switch', url: 'icons/juniper.svg' },
  { label: 'UniFi / Router', url: 'icons/unifi.svg' },
  { label: 'Docker / Linux Host', url: 'icons/docker.svg' },
  { label: 'Portainer', url: 'icons/portainer.svg' },
  { label: 'Proxmox', url: `${DI}/proxmox.svg` },
  { label: 'TrueNAS', url: 'icons/truenas.svg' },
  { label: 'Synology DSM', url: 'icons/synology.svg' },
  { label: 'AdGuard Home', url: 'icons/adguard-home.svg' },
  { label: 'Pi-hole', url: `${DI}/pi-hole.svg` },
  { label: 'Nginx Proxy Manager', url: 'icons/nginx-proxy-manager.svg' },
  { label: 'Traefik', url: `${DI}/traefik.svg` },
  { label: 'Home Assistant', url: 'icons/home-assistant.svg' },
  { label: 'Uptime Kuma', url: 'icons/uptime-kuma.svg' },
  { label: 'OpenCloud', url: 'icons/opencloud.svg' },
  { label: 'Nextcloud', url: `${DI}/nextcloud.svg` },
  { label: 'Mattermost', url: 'icons/mattermost.svg' },
  { label: 'Plex', url: `${DI}/plex.svg` },
  { label: 'Jellyfin', url: `${DI}/jellyfin.svg` },
  { label: 'Grafana', url: `${DI}/grafana.svg` },
  { label: 'Vaultwarden', url: `${DI}/vaultwarden.svg` },
  { label: 'Gitea', url: `${DI}/gitea.svg` },
  { label: 'Ollama / AI', url: `${DI}/ollama.svg` },
  { label: 'Omada / Access Point', url: `${DI}/tp-link-omada.svg` },
  { label: 'ESPHome / IoT', url: `${DI}/esphome.svg` },
  { label: 'Zigbee2MQTT / IoT', url: `${DI}/zigbee2mqtt.svg` },
  { label: 'Frigate / Cameras', url: `${DI}/frigate.svg` },
  { label: 'Code / Utility', url: 'icons/code.svg' },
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
