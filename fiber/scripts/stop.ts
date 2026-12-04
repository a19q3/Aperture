/**
 * Stop the Fiber nodes started by `pnpm fiber:start`.
 *
 *   pnpm fiber:stop            # graceful SIGTERM
 *   pnpm fiber:stop -- --force # also SIGKILL anything still listening
 */
import { NODE_IDS, stopNode, isRunning, pidPath, NODES } from './lib.js';
import fs from 'node:fs';

const force = process.argv.includes('--force');

for (const id of NODE_IDS) {
  const was = isRunning(id);
  const stopped = stopNode(id);
  console.log(`• ${id.padEnd(7)} ${stopped ? 'stopped' : was ? 'not stopped' : 'not running'}`);
}

if (force) {
  // Anything left over from a crashed run: kill by listening port.
  const { execSync } = await import('node:child_process');
  for (const id of NODE_IDS) {
    const port = NODES[id].p2pPort;
    try {
      const out = execSync(`ss -ltnp 2>/dev/null | grep ':${port} ' || true`, { encoding: 'utf8' });
      const pid = /pid=(\d+)/.exec(out)?.[1];
      if (pid) {
        process.kill(Number(pid), 'SIGKILL');
        console.log(`• ${id.padEnd(7)} force-killed pid ${pid}`);
      }
    } catch {
      /* nothing listening */
    }
    if (fs.existsSync(pidPath(id))) fs.rmSync(pidPath(id), { force: true });
  }
}
