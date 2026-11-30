import http from 'node:http';
import fs from 'node:fs';
import { identifyService } from './fingerprints.js';

export const DEFAULT_DOCKER_SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';

export function isDockerAvailable(socketPath = DEFAULT_DOCKER_SOCKET) {
  try {
    return Boolean(socketPath) && fs.existsSync(socketPath);
  } catch {
    return false;
  }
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
 * topology service suggestions. Supports optional `homelab.*` container labels.
 */
export function parseDockerContainers(containers, hostIp = '127.0.0.1') {
  const discovered = [];
  for (const c of containers || []) {
    const labels = c.Labels || {};
    if (labels['homelab.ignore'] === 'true') continue;
    const rawName = String((c.Names && c.Names[0]) || c.Id || 'container').replace(/^\//, '');
    const image = String(c.Image || '');
    const ports = (c.Ports || []).filter((p) => p.PublicPort && p.Type === 'tcp');
    // Pick the first published TCP port (preferring HTTPS/HTTP common ports)
    ports.sort((a, b) => a.PublicPort - b.PublicPort);
    const pubPort = ports[0]?.PublicPort || null;

    const guessed = identifyService({
      port: pubPort || 80,
      title: `${rawName} ${image}`,
      serverHeader: '',
      bodySnippet: image,
    });

    const isTls = pubPort === 443 || pubPort === 8443 || pubPort === 9443 || pubPort === 5001 || pubPort === 8006;
    const proto = isTls ? 'https' : 'http';
    const defaultUrl = pubPort
      ? pubPort === 80 || pubPort === 443
        ? `${proto}://${hostIp}`
        : `${proto}://${hostIp}:${pubPort}`
      : `http://${hostIp}`;

    discovered.push({
      id: rawName,
      name: labels['homelab.name'] || (guessed.name.startsWith('Web Service') ? rawName : guessed.name),
      role: labels['homelab.role'] || guessed.role || 'service',
      ip: hostIp,
      port: pubPort || 80,
      url: labels['homelab.url'] || defaultUrl,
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
    throw new Error(`Docker socket not found at ${socketPath}. Mount /var/run/docker.sock:ro in docker-compose.yml.`);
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
