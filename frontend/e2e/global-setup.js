import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../backend');

/** Reset the demo workspace (Alice, Bob, Carol, Dave + seeded boards) before the run. */
export default function globalSetup() {
  execFileSync(process.execPath, ['scripts/seed.js'], { cwd: backendDir, stdio: 'ignore', env: process.env });
}
