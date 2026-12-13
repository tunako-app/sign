// `npm run dev:env`: creates .env.dev once with the random secrets of a development setup (nothing secret is
// committed): SIGN_SECRET_KEY encrypts what Sign keeps secret (signing links, the sealing certificate, the SMS key),
// SEALER_TOKEN is what the sealer asks for. Idempotent.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const envFile = join(dirname(fileURLToPath(import.meta.url)), '..', '.env.dev');

export function ensureDevEnv() {
  if (!existsSync(envFile)) {
    writeFileSync(
      envFile,
      `SIGN_SECRET_KEY=${randomBytes(32).toString('base64')}\nSEALER_TOKEN=${randomBytes(18).toString('hex')}\n`,
      { mode: 0o600 },
    );
  }
  return Object.fromEntries(
    readFileSync(envFile, 'utf8')
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  ensureDevEnv();
  console.log('dev env ready: .env.dev');
}
