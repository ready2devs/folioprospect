import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getDataMode,
  getKvCredentials,
  getKvReadOnlyCredentials,
  loadEnvFileIfExists,
  parseDataMode,
  parseEnvContent,
} from '../env.js';
import { mergeRemoteSnapshotIntoDb } from '../dbPull.js';
import { shouldAdoptServerLedgerDirectly } from '../../src/api.js';
import { resolveNwHydrationAction } from '../../src/store.js';

describe('server/env', () => {
  it('parseDataMode prioriza flags CLI sobre env y cae en auto', () => {
    expect(parseDataMode([], {})).toBe('auto');
    expect(parseDataMode(['--mode=local'], { FP_DATA_MODE: 'remote' })).toBe('local');
    expect(parseDataMode(['--mode=remote'], { FP_DATA_MODE: 'local' })).toBe('remote');
    expect(parseDataMode([], { FP_DATA_MODE: 'local' })).toBe('local');
    expect(parseDataMode([], { FP_DATA_MODE: 'REMOTE' })).toBe('remote');
  });

  it('getDataMode normaliza valores desconocidos a auto', () => {
    expect(getDataMode({})).toBe('auto');
    expect(getDataMode({ FP_DATA_MODE: 'weird' })).toBe('auto');
    expect(getDataMode({ FP_DATA_MODE: 'local' })).toBe('local');
    expect(getDataMode({ FP_DATA_MODE: 'remote' })).toBe('remote');
  });

  it('getKvCredentials devuelve null en modo local aunque existan credenciales', () => {
    const envWithSecrets = {
      FP_DATA_MODE: 'local',
      KV_REST_API_URL: 'https://example.upstash.io',
      KV_REST_API_TOKEN: 'secret-token',
    };
    expect(getKvCredentials(envWithSecrets)).toBeNull();
  });

  it('getKvCredentials devuelve url sin slash final y token en modo auto o remote', () => {
    expect(
      getKvCredentials({
        FP_DATA_MODE: 'remote',
        KV_REST_API_URL: 'https://example.upstash.io/',
        KV_REST_API_TOKEN: 'tok123',
      })
    ).toEqual({ url: 'https://example.upstash.io', token: 'tok123' });

    expect(
      getKvCredentials({
        UPSTASH_REDIS_REST_URL: 'https://redis.upstash.io',
        UPSTASH_REDIS_REST_TOKEN: 'tok456',
      })
    ).toEqual({ url: 'https://redis.upstash.io', token: 'tok456' });

    expect(getKvCredentials({ KV_REST_API_URL: 'https://only-url' })).toBeNull();
  });

  it('getKvReadOnlyCredentials usa solo el token read-only y nunca escala al token de escritura', () => {
    expect(
      getKvReadOnlyCredentials({
        FP_DATA_MODE: 'local',
        KV_REST_API_URL: 'https://example.upstash.io/',
        KV_REST_API_READ_ONLY_TOKEN: 'ro-token',
      })
    ).toEqual({ url: 'https://example.upstash.io', token: 'ro-token' });

    expect(
      getKvReadOnlyCredentials({
        KV_REST_API_URL: 'https://example.upstash.io',
        KV_REST_API_TOKEN: 'rw-token-only',
      })
    ).toBeNull();
  });

  it('parseEnvContent soporta comentarios, comillas, export y CRLF', () => {
    const parsed = parseEnvContent(
      [
        '# Comentario',
        'KV_REST_API_URL="https://db.upstash.io"',
        "export KV_REST_API_TOKEN='abc=123=='",
        'EMPTY=',
        'FP_REMOTE_URL=https://folioprospect.vercel.app',
      ].join('\r\n')
    );
    expect(parsed).toEqual({
      KV_REST_API_URL: 'https://db.upstash.io',
      KV_REST_API_TOKEN: 'abc=123==',
      EMPTY: '',
      FP_REMOTE_URL: 'https://folioprospect.vercel.app',
    });
  });

  it('loadEnvFileIfExists carga sin pisar variables ya definidas', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-env-test-'));
    const envPath = path.join(dir, '.env.local');
    fs.writeFileSync(
      envPath,
      'KV_REST_API_URL=https://from-file.io\nKV_REST_API_TOKEN=from-file\n',
      'utf8'
    );
    const target: NodeJS.ProcessEnv = { KV_REST_API_URL: 'https://already-set.io' };
    expect(loadEnvFileIfExists(envPath, target)).toBe(true);
    expect(target.KV_REST_API_URL).toBe('https://already-set.io');
    expect(target.KV_REST_API_TOKEN).toBe('from-file');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('mergeRemoteSnapshotIntoDb', () => {
  const samplePortfolio = {
    id: 'p1',
    title: 'Personal largo plazo',
    currency: 'USD' as const,
    benchmark: 'SP:SPX',
    riskFreeRate: 2,
    startPoint: 1756166400000,
    trades: [
      {
        id: 1,
        time: 1756166400000,
        symbol: 'NASDAQ:NVDA',
        isBuy: true,
        qty: 10,
        price: 120,
        commission: 0,
      },
    ],
    cash: [],
    dividends: [],
    splits: [],
    illiquid: [],
  };

  it('construye DatabaseSchema limpio preservando tombstones y agregando assetMeta faltante', () => {
    const merged = mergeRemoteSnapshotIntoDb(
      {
        tombstones: { '99': 1700000000000 },
        assetMeta: {},
      },
      {
        health: { ok: true, updatedAt: '2026-12-14T19:51:08.883Z' },
        evaluate: {
          portfolio: samplePortfolio,
          deletedIds: ['100'],
          holdings: [
            {
              symbol: 'NASDAQ:NVDA',
              ticker: 'NVDA',
              exchange: 'NASDAQ',
              name: 'NVIDIA Corp',
              sector: 'Technology',
              assetType: 'Stock',
            },
          ],
          closedHoldings: [],
        },
        nwSettings: {
          data: {
            brokerCashUsd: 247.72,
            cashReserveUsd: 10000,
            includeCryptoInCcl: true,
          },
          updatedAt: 1797274499940,
        },
      },
      {},
      1797300000000
    );

    expect(merged.portfolios).toHaveLength(1);
    expect(merged.portfolios[0].trades).toHaveLength(1);
    expect(merged.updatedAt).toBe('2026-12-14T19:51:08.883Z');
    expect(merged.tombstones).toEqual({
      '99': 1700000000000,
      '100': 1797300000000,
    });
    expect(merged.assetMeta['NASDAQ:NVDA']?.name).toBe('NVIDIA Corp');
    expect(merged.nwSettings?.data.cashReserveUsd).toBe(10000);
    expect(merged.nwSettings?.data.brokerCashUsd).toBe(247.72);
    expect(merged.nwSettings?.updatedAt).toBe(1797274499940);
  });

  it('rechaza snapshots sin portafolio ni operaciones válidas', () => {
    expect(() =>
      mergeRemoteSnapshotIntoDb(null, {
        health: { ok: true },
        evaluate: { portfolio: { ...samplePortfolio, trades: [] } },
        nwSettings: null,
      })
    ).toThrow();
  });

  it('agrega a tombstones los ids locales ausentes en remoto y fija syncEpoch', () => {
    const merged = mergeRemoteSnapshotIntoDb(
      {
        portfolios: [
          {
            ...samplePortfolio,
            trades: [
              ...samplePortfolio.trades,
              {
                id: 1792798148845,
                time: 1792798141598,
                symbol: 'BINANCE:USDTUSDT',
                isBuy: true,
                qty: 1000,
                price: 1,
                commission: 0,
              },
            ],
          },
        ],
        tombstones: {},
        assetMeta: {},
      },
      {
        health: { ok: true, updatedAt: '2026-12-14T19:51:08.883Z' },
        evaluate: { portfolio: samplePortfolio, deletedIds: [] },
        nwSettings: null,
      },
      {},
      1797306500000
    );

    expect(merged.syncEpoch).toBe(new Date(1797306500000).toISOString());
    expect(merged.tombstones['1792798148845']).toBe(1797306500000);
  });
});

describe('shouldAdoptServerLedgerDirectly', () => {
  it('adopta directo si falta persistence legado o cambia local <-> kv', () => {
    expect(
      shouldAdoptServerLedgerDirectly(
        { persistence: undefined, syncEpoch: undefined },
        { persistence: 'local', syncEpoch: '2026-12-15T00:00:00.000Z' }
      )
    ).toBe(true);

    expect(
      shouldAdoptServerLedgerDirectly(
        { persistence: 'local', syncEpoch: '2026-12-15T00:00:00.000Z' },
        { persistence: 'kv', syncEpoch: null }
      )
    ).toBe(true);
  });

  it('adopta directo si cambia syncEpoch tras un db:pull', () => {
    expect(
      shouldAdoptServerLedgerDirectly(
        { persistence: 'local', syncEpoch: '2026-12-15T00:00:00.000Z' },
        { persistence: 'local', syncEpoch: '2026-12-15T03:00:00.000Z' }
      )
    ).toBe(true);
  });

  it('permite planLedgerSync normal cuando persistence y syncEpoch coinciden', () => {
    expect(
      shouldAdoptServerLedgerDirectly(
        { persistence: 'local', syncEpoch: '2026-12-15T03:00:00.000Z' },
        { persistence: 'local', syncEpoch: '2026-12-15T03:00:00.000Z' }
      )
    ).toBe(false);

    expect(
      shouldAdoptServerLedgerDirectly(
        { persistence: 'kv', syncEpoch: null },
        { persistence: 'kv', syncEpoch: null }
      )
    ).toBe(false);
  });
});

describe('resolveNwHydrationAction', () => {
  const sampleData = {
    brokerCashUsd: 0,
    cashReserveUsd: 10000,
    includeCryptoInCcl: true,
    cclOverride: null,
    mepOverride: null,
    cclBaseOverride: null,
    sellCommPct: 0.5,
    mepBuyCommPct: 0.5,
    mepSellCommPct: 0.5,
    fxDiffOverride: null,
  };

  it('al cambiar de local a kv adopta el servidor aunque localTs sea más nuevo', () => {
    expect(
      resolveNwHydrationAction({
        serverStored: { data: sampleData, updatedAt: 1000 },
        localTs: 999999999,
        prevPersistence: 'local',
        currentPersistence: 'kv',
      })
    ).toBe('adopt_server');
  });

  it('al cambiar de local a kv sin datos en servidor hace noop (nunca pisa prod)', () => {
    expect(
      resolveNwHydrationAction({
        serverStored: null,
        localTs: 999999999,
        prevPersistence: 'local',
        currentPersistence: 'kv',
      })
    ).toBe('noop');
  });

  it('en el mismo modo respeta el updatedAt más reciente', () => {
    expect(
      resolveNwHydrationAction({
        serverStored: { data: sampleData, updatedAt: 2000 },
        localTs: 1000,
        prevPersistence: 'kv',
        currentPersistence: 'kv',
      })
    ).toBe('adopt_server');

    expect(
      resolveNwHydrationAction({
        serverStored: { data: sampleData, updatedAt: 1000 },
        localTs: 2000,
        prevPersistence: 'kv',
        currentPersistence: 'kv',
      })
    ).toBe('push_local');
  });
});
