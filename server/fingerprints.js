const DI = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg';

export const SCAN_PORTS = [
  { port: 80, tls: false },
  { port: 443, tls: true },
  { port: 81, tls: false },
  { port: 3000, tls: false },
  { port: 3001, tls: false },
  { port: 5000, tls: false },
  { port: 5001, tls: true },
  { port: 8006, tls: true },
  { port: 8065, tls: false },
  { port: 8080, tls: false },
  { port: 8096, tls: false },
  { port: 8123, tls: false },
  { port: 8443, tls: true },
  { port: 9000, tls: false },
  { port: 9090, tls: false },
  { port: 9443, tls: true },
  { port: 11443, tls: true },
  { port: 32400, tls: false },
];

const RULES = [
  { match: /pfsense/i, name: 'pfSense Firewall', role: 'router', iconUrl: 'icons/pfsense.svg', description: 'pfSense firewall and router.' },
  { match: /opnsense/i, name: 'OPNsense Firewall', role: 'router', iconUrl: `${DI}/opnsense.svg`, description: 'OPNsense firewall and router.' },
  { match: /juniper|j-web/i, name: 'Juniper Switch', role: 'switch', iconUrl: 'icons/juniper.svg', description: 'Juniper managed network switch.' },
  { match: /unifi/i, ports: [8443, 11443], name: 'UniFi OS Console', role: 'router', iconUrl: 'icons/unifi.svg', description: 'Ubiquiti UniFi network controller.' },
  { match: /proxmox/i, ports: [8006], name: 'Proxmox VE', role: 'host', iconUrl: `${DI}/proxmox.svg`, description: 'Proxmox virtualization host.' },
  { match: /truenas/i, name: 'TrueNAS', role: 'host', iconUrl: 'icons/truenas.svg', description: 'TrueNAS storage and apps server.' },
  { match: /synology|diskstation/i, ports: [5000, 5001], name: 'Synology DSM', role: 'host', iconUrl: 'icons/synology.svg', description: 'Synology DiskStation Manager NAS.' },
  { match: /adguard home/i, name: 'AdGuard Home', role: 'service', iconUrl: 'icons/adguard-home.svg', description: 'Network-wide DNS ad blocker.' },
  { match: /pi-hole/i, name: 'Pi-hole', role: 'service', iconUrl: `${DI}/pi-hole.svg`, description: 'Pi-hole DNS sinkhole.' },
  { match: /portainer/i, ports: [9000, 9443], name: 'Portainer', role: 'service', iconUrl: 'icons/portainer.svg', description: 'Docker container orchestration UI.' },
  { match: /nginx proxy manager/i, ports: [81], name: 'Nginx Proxy Manager', role: 'service', iconUrl: 'icons/nginx-proxy-manager.svg', description: 'Reverse proxy and SSL manager.' },
  { match: /home assistant/i, ports: [8123], name: 'Home Assistant', role: 'service', iconUrl: 'icons/home-assistant.svg', description: 'Smart home automation platform.' },
  { match: /uptime kuma/i, ports: [3001], name: 'Uptime Kuma', role: 'service', iconUrl: 'icons/uptime-kuma.svg', description: 'Self-hosted uptime monitoring.' },
  { match: /opencloud/i, name: 'OpenCloud', role: 'service', iconUrl: 'icons/opencloud.svg', description: 'Self-hosted cloud storage.' },
  { match: /nextcloud/i, name: 'Nextcloud', role: 'service', iconUrl: `${DI}/nextcloud.svg`, description: 'Self-hosted cloud and productivity suite.' },
  { match: /mattermost/i, ports: [8065], name: 'Mattermost', role: 'service', iconUrl: 'icons/mattermost.svg', description: 'Self-hosted team chat.' },
  { match: /jellyfin/i, ports: [8096], name: 'Jellyfin', role: 'service', iconUrl: `${DI}/jellyfin.svg`, description: 'Open-source media server.' },
  { match: /plex/i, ports: [32400], name: 'Plex Media Server', role: 'service', iconUrl: `${DI}/plex.svg`, description: 'Media streaming server.' },
  { match: /grafana/i, name: 'Grafana', role: 'service', iconUrl: `${DI}/grafana.svg`, description: 'Metrics and observability dashboards.' },
  { match: /vaultwarden|bitwarden/i, name: 'Vaultwarden', role: 'service', iconUrl: `${DI}/vaultwarden.svg`, description: 'Self-hosted password manager.' },
  { match: /gitea/i, name: 'Gitea', role: 'service', iconUrl: `${DI}/gitea.svg`, description: 'Self-hosted Git service.' },
  { match: /traefik/i, name: 'Traefik', role: 'service', iconUrl: `${DI}/traefik.svg`, description: 'Cloud-native edge reverse proxy.' },
  { match: /ollama|open webui/i, name: 'Ollama / Open WebUI', role: 'service', iconUrl: `${DI}/ollama.svg`, description: 'Local LLM inference interface.' },
  { match: /cockpit/i, ports: [9090], name: 'Cockpit', role: 'host', iconUrl: 'icons/docker.svg', description: 'Linux server web console.' },
];

export function identifyService({ port, title, serverHeader, bodySnippet }) {
  const hay = `${title || ''} ${serverHeader || ''} ${bodySnippet || ''}`;
  for (const r of RULES) {
    if (r.match && r.match.test(hay)) {
      return { name: r.name, role: r.role, iconUrl: r.iconUrl, description: r.description };
    }
  }
  for (const r of RULES) {
    if (r.ports && r.ports.includes(port)) {
      return { name: r.name, role: r.role, iconUrl: r.iconUrl, description: r.description };
    }
  }
  return {
    name: title ? title.slice(0, 32) : `Web Service (${port})`,
    role: 'service',
    iconUrl: 'icons/code.svg',
    description: `HTTP${port === 443 ? 'S' : ''} service discovered on port ${port}.`,
  };
}
