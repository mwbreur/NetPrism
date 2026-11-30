import http from 'node:http';
import fs from 'node:fs';
import { identifyService } from './fingerprints.js';

export const DEFAULT_DOCKER_SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';

const HTTPS_PORTS = new Set([443, 8443, 9443, 8006, 5001, 11443]);
const PREFERRED_PORT_ORDER = [
  443, 9443, 8443, 8006, 5001, 11443, // HTTPS web UIs first
  8123, 3001, 3000, 8096, 8080, 81, 9000, 8065, 5000, 32400, 9090, 80, // well-known HTTP web UIs
];

export function isDockerAvailable(socketPath = DEFAULT_DOCKER_SOCKET) {
  try {
    return Boolean(socketPath) && fs.existsSync(socketPath);
  } catch {
    return false;
  }
}

export function selectPreferredPort(ports) {
  const tcp = (ports || []).filter((p) => p && p.PublicPort && p.Type === 'tcp');
  if (!tcp.length) return null;
  const rank = (port) => {
    const idx = PREFERRED_PORT_ORDER.indexOf(port);
    return idx === -1 ? PREFERRED_PORT_ORDER.length + port : idx;
  };
  tcp.sort((a, b) => rank(a.PublicPort) - rank(b.PublicPort));
  return tcp[0].PublicPort;
}

function queryDockerSocket(socketPath, apiPath, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: apiPath, method: 'GET', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`Docker Engine API returned HTTP ${res.statusCode}`));
        }
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Docker socket request timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Pure parser converting Docker `/containers/json` items into discoverable
 * topology service suggestions.
 * - Prefers an explicit `homelab.url` label first.
 * - Otherwise picks the highest-priority published TCP port (HTTPS & known web UIs first).
 * - Skips containers with no published TCP host port (or UDP-only) unless `homelab.url` is set.
 */
export function parseDockerContainers(containers, hostIp = '127.0.0.1') {
  const discovered = [];
  for (const c of containers || []) {
    const labels = c.Labels || {};
    if (labels['homelab.ignore'] === 'true') continue;

    const explicitUrl = typeof labels['homelab.url'] === 'string' ? labels['homelab.url'].trim() : '';
    const pubPort = selectPreferredPort(c.Ports);
    if (!pubPort && !explicitUrl) continue;

    const rawName = String((c.Names && c.Names[0]) || c.Id || 'container').replace(/^\//, '');
    const image = String(c.Image || '');

    const guessed = identifyService({
      port: pubPort || 443,
      title: `${rawName} ${image}`,
      serverHeader: '',
      bodySnippet: image,
    });

    const isTls = pubPort ? HTTPS_PORTS.has(pubPort) : explicitUrl.startsWith('https://');
    const proto = isTls ? 'https' : 'http';
    const defaultUrl =
      pubPort === 80 && !isTls
        ? `http://${hostIp}`
        : pubPort === 443 && isTls
          ? `https://${hostIp}`
          : `${proto}://${hostIp}:${pubPort}`;

    discovered.push({
      id: rawName,
      name: labels['homelab.name'] || (guessed.name.startsWith('Web Service') ? rawName : guessed.name),
      role: labels['homelab.role'] || guessed.role || 'service',
      ip: hostIp,
      port: pubPort || (isTls ? 443 : 80),
      url: explicitUrl || defaultUrl,
      iconUrl: labels['homelab.icon'] || guessed.iconUrl || 'icons/docker.svg',
      description: labels['homelab.description'] || `${guessed.description} (${image})`,
      groupHint: labels['homelab.group'] || undefined,
      title: `Docker · ${image}`,
      source: 'docker',
    });
  }
  return discovered;
}

export async function discoverDocker({ socketPath = DEFAULT_DOCKER_SOCKET, hostIp = '127.0.0.1' } = {}) {
  if (!isDockerAvailable(socketPath)) {
    throw new Error(`Docker socket not found at ${socketPath}. See README for safe Docker socket proxy setup.`);
  }
  const t0 = Date.now();
  const containers = await queryDockerSocket(socketPath, '/containers/json');
  const discovered = parseDockerContainers(containers, hostIp);
  return {
    source: 'docker',
    hostIp,
    containersRunning: containers.length,
    durationMs: Date.now() - t0,
    discovered,
  };
}
