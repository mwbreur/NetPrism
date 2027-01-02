import fs from 'node:fs';

/**
 * Startup guard for DATA_DIR usability (#34).
 *
 * Since the container runs as the unprivileged `node` user (uid/gid 1000),
 * a `/data` volume created by an older root-running image (or a bind mount
 * owned by someone else) is not writable. Rather than failing opaquely on
 * the first topology save, evaluate the directory once at boot and produce
 * an actionable message.
 *
 * Policy:
 *   - directory usable                                  -> { status: 'ok' }
 *   - unusable, admin writes NOT configured             -> { status: 'warn' } (serve read-only)
 *   - unusable, admin writes configured/enabled         -> { status: 'fail' } (refuse to start)
 *
 * @param {string} dataDir resolved absolute path of the data directory
 * @param {{ writesEnabled?: boolean, probe?: (dir: string) => void }} options
 *        `probe` overrides the filesystem check (used by tests); the default
 *        creates the directory when missing and asserts write access.
 * @returns {{ status: 'ok' | 'warn' | 'fail', message?: string }}
 */
export function evaluateDataDir(dataDir, { writesEnabled = false, probe } = {}) {
  const check =
    probe ||
    ((dir) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
    });

  let err;
  try {
    check(dataDir);
    return { status: 'ok' };
  } catch (e) {
    err = e;
  }

  const code = err && err.code ? ` [${err.code}]` : '';
  const message = [
    `DATA_DIR "${dataDir}" is not writable by this process${code}: ${err && err.message}`,
    'NetPrism persists topology.json and telemetry state there.',
    'One-time fix on the host (migrates ownership to uid/gid 1000):',
    '  docker run --rm -v ./data:/data alpine chown -R 1000:1000 /data',
    '  (or, for a plain directory: sudo chown -R 1000:1000 ./data)',
    'Opt-out to keep running as root inside the container (not recommended):',
    '  set user: "0:0" on the netprism service in docker-compose.yml.',
    'Details: README -> Backup & Upgrading -> "Non-root image: one-time /data ownership migration".',
  ].join('\n');

  return { status: writesEnabled ? 'fail' : 'warn', message };
}