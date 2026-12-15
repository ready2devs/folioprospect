import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AssetMeta,
  AssetType,
  NwSettings,
  Portfolio,
} from '../shared/engine/types.js';
import {
  loadSeedMeta,
  normalizeDatabase,
  sanitizeNwSettings,
  type DatabaseSchema,
} from './db.js';
import { getKvReadOnlyCredentials, loadEnvFileIfExists } from './env.js';

export interface RemoteHoldingSummary {
  symbol: string;
  ticker?: string;
  exchange?: string;
  name?: string;
  sector?: string;
  assetType?: AssetType;
}

export interface RemoteSnapshot {
  health?: { ok?: boolean; updatedAt?: string } | null;
  evaluate?: {
    portfolio?: Portfolio;
    deletedIds?: Array<string | number>;
    holdings?: RemoteHoldingSummary[];
    closedHoldings?: RemoteHoldingSummary[];
    kpis?: { totalGrossPatrimony?: number };
  } | null;
  nwSettings?: { data?: unknown; updatedAt?: number } | null;
}

const DEFAULT_REMOTE_URL = 'https://folioprospect.vercel.app';

/**
 * Collects IDs from `localPortfolio` (trades, cash, dividends, illiquid) that are
 * absent from `remotePortfolio` into `tombstones` and stamps `syncEpoch` so browser
 * `localStorage` copies purge stale local entries instead of re-uploading them.
 */
export function stampPulledDb(
  localDb: Partial<DatabaseSchema> | null,
  nextDb: DatabaseSchema,
  nowMs: number = Date.now()
): DatabaseSchema {
  const localP = localDb?.portfolios?.[0];
  const remoteP = nextDb.portfolios?.[0];
  const tombstones: Record<string, number> = {
    ...(localDb?.tombstones || {}),
    ...(nextDb.tombstones || {}),
  };
  if (localP && remoteP) {
    const collectReplaced = (
      localList: Array<{ id: string | number }> | undefined,
      remoteList: Array<{ id: string | number }> | undefined
    ) => {
      const remoteIds = new Set((remoteList || []).map((x) => String(x.id)));
      for (const item of localList || []) {
        const id = String(item.id);
        if (id && !remoteIds.has(id) && !Number.isFinite(tombstones[id])) {
          tombstones[id] = nowMs;
        }
      }
    };
    collectReplaced(localP.trades, remoteP.trades);
    collectReplaced(localP.cash, remoteP.cash);
    collectReplaced(localP.dividends, remoteP.dividends);
    collectReplaced(localP.illiquid, remoteP.illiquid);
  }
  return normalizeDatabase({
    ...nextDb,
    tombstones,
    syncEpoch: new Date(nowMs).toISOString(),
  });
}

/**
 * Pure merge of a read-only remote snapshot into a local `DatabaseSchema`,
 * preserving known `assetMeta` / `tombstones` while adopting remote portfolio
 * state and `nwSettings`.
 */
export function mergeRemoteSnapshotIntoDb(
  localDb: Partial<DatabaseSchema> | null,
  snapshot: RemoteSnapshot,
  seedMeta: Record<string, AssetMeta> = {},
  nowMs: number = Date.now()
): DatabaseSchema {
  const portfolio = snapshot?.evaluate?.portfolio;
  if (!portfolio || !Array.isArray(portfolio.trades) || portfolio.trades.length === 0) {
    throw new Error(
      'El snapshot remoto no contiene un portafolio válido con operaciones.'
    );
  }

  const assetMeta: Record<string, AssetMeta> = {
    ...seedMeta,
    ...(localDb?.assetMeta || {}),
  };

  const allHoldings: RemoteHoldingSummary[] = [
    ...(snapshot.evaluate?.holdings || []),
    ...(snapshot.evaluate?.closedHoldings || []),
  ];
  for (const h of allHoldings) {
    if (!h?.symbol || assetMeta[h.symbol]) continue;
    const [fallbackExchange = 'NASDAQ', fallbackTicker = h.symbol] = h.symbol.includes(':')
      ? h.symbol.split(':')
      : ['NASDAQ', h.symbol];
    const ticker = h.ticker || fallbackTicker;
    const exchange = h.exchange || fallbackExchange;
    const isCrypto =
      h.assetType === 'Crypto' || exchange === 'BINANCE' || ticker.endsWith('USDT');
    assetMeta[h.symbol] = {
      symbol: h.symbol,
      ticker,
      exchange,
      yahoo: isCrypto ? ticker.replace(/USDT$/, '-USD') : ticker,
      name: h.name || ticker,
      sector: h.sector || (isCrypto ? 'Crypto' : 'Technology'),
      industry: '',
      country: 'United States',
      assetType: h.assetType || (isCrypto ? 'Crypto' : 'Stock'),
      currency: 'USD',
    };
  }

  const tombstones: Record<string, number> = {
    ...(localDb?.tombstones || {}),
  };
  for (const rawId of snapshot.evaluate?.deletedIds || []) {
    const id = String(rawId);
    if (!id) continue;
    if (!Number.isFinite(tombstones[id])) {
      tombstones[id] = nowMs;
    }
  }

  let nwSettings: { data: NwSettings; updatedAt: number } | null = null;
  if (snapshot.nwSettings?.data) {
    const sanitized = sanitizeNwSettings(snapshot.nwSettings.data);
    if (sanitized) {
      nwSettings = {
        data: sanitized,
        updatedAt: Number(snapshot.nwSettings.updatedAt) || nowMs,
      };
    }
  }

  return stampPulledDb(
    localDb,
    {
      portfolios: [portfolio],
      assetMeta,
      updatedAt: snapshot.health?.updatedAt || new Date(nowMs).toISOString(),
      tombstones,
      nwSettings,
    },
    nowMs
  );
}

function resolveRemoteUrl(argv: string[]): string {
  for (const arg of argv) {
    if (arg.startsWith('--url=')) {
      const val = arg.slice('--url='.length).trim();
      if (val) return val.replace(/\/$/, '');
    }
  }
  const envUrl = (process.env.FP_REMOTE_URL || '').trim();
  return (envUrl || DEFAULT_REMOTE_URL).replace(/\/$/, '');
}

/**
 * Fetches the authoritative `folioprospect:db` JSON directly from Upstash Redis
 * using a strictly read-only token (`KV_REST_API_READ_ONLY_TOKEN`).
 */
export async function fetchRemoteDbViaReadOnlyKv(creds: {
  url: string;
  token: string;
}): Promise<DatabaseSchema | null> {
  const res = await fetch(`${creds.url}/get/${encodeURIComponent('folioprospect:db')}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${creds.token}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} al leer Upstash Redis (read-only)`);
  }
  const data: any = await res.json();
  if (!data?.result) return null;
  const parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
  if (!parsed || !Array.isArray(parsed.portfolios) || parsed.portfolios.length === 0) {
    return null;
  }
  return normalizeDatabase(parsed as DatabaseSchema);
}

async function fetchJsonGet<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    method: 'GET',
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} al consultar ${url}`);
  }
  return (await res.json()) as T;
}

async function runCli(): Promise<void> {
  loadEnvFileIfExists(path.resolve(process.cwd(), '.env.local'));
  loadEnvFileIfExists(path.resolve(process.cwd(), '.env'));

  const argv = process.argv.slice(2);
  const forceHttp = argv.includes('--from-http');
  const baseUrl = resolveRemoteUrl(argv);
  const dataDir = path.resolve(process.cwd(), 'data');
  const dbPath = path.join(dataDir, 'db.json');
  const backupPath = path.join(dataDir, 'db.backup.json');

  let localDb: Partial<DatabaseSchema> | null = null;
  if (fs.existsSync(dbPath)) {
    try {
      localDb = JSON.parse(fs.readFileSync(dbPath, 'utf8')) as Partial<DatabaseSchema>;
      fs.copyFileSync(dbPath, backupPath);
    } catch {
      localDb = null;
    }
  }

  let nextDb: DatabaseSchema | null = null;
  let openHoldingsCount: number | null = null;

  const roKv = !forceHttp ? getKvReadOnlyCredentials() : null;
  if (roKv) {
    console.log(
      '[db:pull] Descargando foto directa de solo lectura desde Upstash Redis (KV_REST_API_READ_ONLY_TOKEN)...'
    );
    const kvDb = await fetchRemoteDbViaReadOnlyKv(roKv);
    if (kvDb) {
      nextDb = stampPulledDb(localDb, kvDb);
    } else {
      console.warn(
        '[db:pull] Upstash devolvió vacío o inválido; usando respaldo HTTP GET desde Vercel...'
      );
    }
  }

  if (!nextDb) {
    console.log(`[db:pull] Descargando foto de solo lectura desde ${baseUrl}...`);
    const [health, evaluate, nwSettings] = await Promise.all([
      fetchJsonGet<RemoteSnapshot['health']>(`${baseUrl}/api/health`),
      fetchJsonGet<RemoteSnapshot['evaluate']>(
        `${baseUrl}/api/portfolios/overview/evaluate`
      ),
      fetchJsonGet<RemoteSnapshot['nwSettings']>(`${baseUrl}/api/settings/nw`),
    ]);

    let seedMeta: Record<string, AssetMeta> = {};
    try {
      seedMeta = loadSeedMeta();
    } catch {
      seedMeta = {};
    }

    nextDb = mergeRemoteSnapshotIntoDb(
      localDb,
      { health, evaluate, nwSettings },
      seedMeta
    );
    openHoldingsCount = evaluate?.holdings?.length ?? null;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const tmpPath = `${dbPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextDb, null, 2), 'utf8');
  fs.renameSync(tmpPath, dbPath);

  const prevTrades = localDb?.portfolios?.[0]?.trades?.length ?? 0;
  const nextTrades = nextDb.portfolios[0]?.trades?.length ?? 0;
  const prevReserve = localDb?.nwSettings?.data?.cashReserveUsd ?? 0;
  const nextReserve = nextDb.nwSettings?.data?.cashReserveUsd ?? 0;
  const prevBroker = localDb?.nwSettings?.data?.brokerCashUsd ?? 0;
  const nextBroker = nextDb.nwSettings?.data?.brokerCashUsd ?? 0;
  const watchlistCount = nextDb.nwSettings?.data?.watchlist?.items?.length ?? 0;

  console.log('[db:pull] Sincronización completada en data/db.json:');
  console.log(`  - Operaciones:     ${prevTrades} -> ${nextTrades}`);
  if (openHoldingsCount !== null) {
    console.log(`  - Posiciones:      ${openHoldingsCount} abiertas`);
  }
  console.log(`  - Reserva USD:     ${prevReserve} -> ${nextReserve}`);
  console.log(`  - Cash comitente:  ${prevBroker} -> ${nextBroker}`);
  console.log(`  - Watchlist:       ${watchlistCount} activos`);
  console.log(`  - updatedAt:       ${nextDb.updatedAt}`);
  if (fs.existsSync(backupPath)) {
    console.log(`  - Respaldo previo: data/db.backup.json`);
  }
  console.log(
    '[db:pull] Si ya tenías "npm run dev" abierto, reinicialo (Ctrl+C y npm run dev) para recargar la base.'
  );
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isEntrypoint) {
  runCli().catch((err) => {
    console.error('[db:pull] Error al sincronizar:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
