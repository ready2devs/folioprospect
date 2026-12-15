import fs from 'node:fs';

export type DataMode = 'local' | 'remote' | 'auto';

/**
 * Resolves the data mode from CLI arguments (`--mode=local` | `--mode=remote`)
 * or `FP_DATA_MODE` environment variable. Defaults to `'auto'` (Vercel / tests).
 */
export function parseDataMode(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): DataMode {
  for (const arg of argv) {
    if (arg === '--mode=local') return 'local';
    if (arg === '--mode=remote') return 'remote';
  }
  return getDataMode(env);
}

/**
 * Returns the active `FP_DATA_MODE` from environment variables (`'local'`,
 * `'remote'`, or `'auto'`).
 */
export function getDataMode(env: NodeJS.ProcessEnv = process.env): DataMode {
  const raw = (env.FP_DATA_MODE || '').trim().toLowerCase();
  if (raw === 'local') return 'local';
  if (raw === 'remote') return 'remote';
  return 'auto';
}

/**
 * Returns Upstash Redis REST credentials when enabled, or `null` when
 * running in explicit `local` mode or when credentials are missing.
 */
export function getKvCredentials(
  env: NodeJS.ProcessEnv = process.env
): { url: string; token: string } | null {
  if (getDataMode(env) === 'local') return null;
  const rawUrl = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '';
  const rawToken = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || '';
  const url = rawUrl.trim().replace(/\/$/, '');
  const token = rawToken.trim();
  if (!url || !token) return null;
  return { url, token };
}

/**
 * Returns strictly read-only Upstash Redis REST credentials
 * (`KV_REST_API_READ_ONLY_TOKEN`), never falling back to the write token.
 * Safe for `db:pull` even when `FP_DATA_MODE=local`.
 */
export function getKvReadOnlyCredentials(
  env: NodeJS.ProcessEnv = process.env
): { url: string; token: string } | null {
  const rawUrl = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '';
  const rawToken =
    env.KV_REST_API_READ_ONLY_TOKEN || env.UPSTASH_REDIS_REST_READ_ONLY_TOKEN || '';
  const url = rawUrl.trim().replace(/\/$/, '');
  const token = rawToken.trim();
  if (!url || !token) return null;
  return { url, token };
}

/**
 * Parses `.env`-formatted text into key/value pairs without mutating `process.env`.
 */
export function parseEnvContent(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = content.replace(/\r/g, '').split('\n');
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;
    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = withoutExport.slice(0, eqIdx).trim();
    if (!key) continue;
    let val = withoutExport.slice(eqIdx + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/**
 * Loads key/value pairs from an env file into `targetEnv` when it exists,
 * without overwriting already populated non-empty variables.
 */
export function loadEnvFileIfExists(
  filePath: string,
  targetEnv: NodeJS.ProcessEnv = process.env
): boolean {
  if (!fs.existsSync(filePath)) return false;
  try {
    const parsed = parseEnvContent(fs.readFileSync(filePath, 'utf8'));
    for (const [key, value] of Object.entries(parsed)) {
      if (targetEnv[key] === undefined || targetEnv[key] === '') {
        targetEnv[key] = value;
      }
    }
    return true;
  } catch {
    return false;
  }
}
