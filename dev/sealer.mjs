// `npm run dev:sealer`: runs the sealer (pyHanko) as a child process from sealer/.venv, on SEALER_PORT (5150).
// First time: `python3 -m venv sealer/.venv && sealer/.venv/bin/pip install -r sealer/requirements.txt`.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sealer = join(dirname(fileURLToPath(import.meta.url)), '..', 'sealer');
const python = join(sealer, '.venv', 'bin', 'python');
if (!existsSync(python)) {
  console.error(
    'sealer/.venv is missing: python3 -m venv sealer/.venv && sealer/.venv/bin/pip install -r sealer/requirements.txt',
  );
  process.exit(1);
}
const child = spawn(python, ['-W', 'ignore', 'app.py'], { cwd: sealer, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
