import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateLedger,
  buildPortfolioSeries,
  computeRiskMetrics,
  computeFairValue,
  runPortfolioProjection,
} from '../index.js';
import type { Portfolio, AssetMeta, QuoteData } from '../types.js';

const seedRaw = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'data/seed/tradingview_extract.json'), 'utf8')
);
const metaMap: Record<string, AssetMeta> = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'data/seed/asset_meta.json'), 'utf8')
);
const histMap = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'data/seed/price_history_snapshot.json'), 'utf8')
);

function buildSeedPortfolio(): Portfolio {
  return {
    id: seedRaw.portfolioId,
    title: seedRaw.settings.title,
    currency: 'USD',
    benchmark: seedRaw.settings.benchmark,
    riskFreeRate: seedRaw.settings.risk_free_rate,
    startPoint: seedRaw.summary.data.start_point,
    trades: seedRaw.trades.map((t: any) => ({
      id: t.id,
      time: t.time,
      symbol: t.symbol,
      isBuy: t.is_buy,
      qty: t.qty,
      price: t.price,
      commission: t.commission,
      comment: t.comment || '',
    })),
    cash: [],
    dividends: [],
    splits: [],
    illiquid: [],
  };
}

describe('FolioProspect Financial Engine — TradingView REA Parity', () => {
  it('reconstructs all 20 open holdings, exact quantities, free_cash and realized gain from the 30 trades', () => {
    const portfolio = buildSeedPortfolio();
    const quotes: Record<string, QuoteData> = {};
    for (const h of seedRaw.holdings.opened) {
      const prevClose = h.last_price - h.daily_gain.v / h.qty;
      quotes[h.symbol] = {
        symbol: h.symbol,
        price: h.last_price,
        prevClose,
        change: h.last_price - prevClose,
        changePct: h.daily_gain.p,
        currency: 'USD',
      };
    }

    const res = evaluateLedger(portfolio, metaMap, quotes);
    expect(res.holdings.length).toBe(20);
    expect(res.kpis.openHoldingsCount).toBe(20);

    // Check free cash (-134,853.81 USD)
    expect(res.kpis.freeCash).toBeCloseTo(-134853.81, 1);

    // Check realized gain (+10,168.39 USD)
    expect(res.kpis.realizedGain.v).toBeCloseTo(10168.39, 1);

    // Check gross holdings value & net portfolio value (within USDT/USD intraday tick ~9 USD on 180.6k)
    expect(Math.abs(res.kpis.grossHoldingsValue - 180676.62)).toBeLessThan(12);
    expect(Math.abs(res.kpis.portfolioValue - 45822.81)).toBeLessThan(12);

    // Check distribution by Asset Type (Stock, Dr, Crypto)
    const byType = Object.fromEntries(res.distributionByType.map((d) => [d.key, d]));
    expect(byType.Stock.allocation).toBeCloseTo(73.85, 0);
    expect(byType.Dr.allocation).toBeCloseTo(17.54, 0);
    expect(byType.Crypto.allocation).toBeCloseTo(8.61, 0);
  });

  it('reconstructs historical series, monthly Modified Dietz returns and risk metrics', () => {
    const portfolio = buildSeedPortfolio();
    const series = buildPortfolioSeries(portfolio, histMap, {}, 'SP:SPX');
    expect(series.daily.length).toBeGreaterThan(250);
    expect(series.monthly.length).toBe(15);

    const apr26 = series.monthly.find((m) => m.month === '2026-04')!;
    expect(apr26.userReturnPct).toBeCloseTo(20.48, 1);

    const may26 = series.monthly.find((m) => m.month === '2026-05')!;
    expect(may26.userReturnPct).toBeCloseTo(10.65, 1);

    expect(series.twrAllPct).toBeGreaterThan(34);
    expect(series.twrAllPct).toBeLessThan(38);

    const risk = computeRiskMetrics(portfolio, series.monthly, series.daily, series.dailyReturns);
    expect(risk.beta).toBeGreaterThan(1.5);
    expect(risk.beta).toBeLessThan(2.1);
    expect(risk.sharpeRatio.user).toBeGreaterThan(0.25);
    expect(risk.sortinoRatio.user).toBeGreaterThan(0.65);
  });

  it('ignores a sell dated before the first buy (no phantom realized, position opens cleanly)', () => {
    // Caso real HSAI (2026-11-10): la venta se cargó con fecha «hace 1
    // año» y quedó ANTES de la compra. El motor generaba un realizado
    // fantasma por el producido total y la compra reabría la posición.
    const t0 = 1_700_000_000_000;
    const portfolio: Portfolio = {
      ...buildSeedPortfolio(),
      trades: [
        { id: 1, time: t0, symbol: 'NASDAQ:HSAI', isBuy: false, qty: 150, price: 14.28, commission: 4.29, comment: '' },
        { id: 2, time: t0 + 15 * 86400000, symbol: 'NASDAQ:HSAI', isBuy: true, qty: 150, price: 19.98, commission: 0, comment: '' },
      ],
    };
    const res = evaluateLedger(portfolio, metaMap, {});
    const hsai = res.holdings.find((h) => h.symbol === 'NASDAQ:HSAI');
    expect(hsai).toBeDefined();
    expect(hsai!.qty).toBe(150);
    expect(hsai!.realizedGain).toBe(0);
    expect(hsai!.firstBuyTime).toBe(t0 + 15 * 86400000);
    expect(res.closedHoldings.find((h) => h.symbol === 'NASDAQ:HSAI')).toBeUndefined();
    expect(res.kpis.realizedGain.v).toBe(0);
  });

  it('closes the position when the sell qty slightly exceeds the recorded position (basis capped)', () => {
    // Venta de 150,016796 contra una posición registrada de 150 (la
    // fracción real del broker): cierra igual y el costo removido no
    // supera la base invertida.
    const t0 = 1_700_000_000_000;
    const portfolio: Portfolio = {
      ...buildSeedPortfolio(),
      trades: [
        { id: 1, time: t0, symbol: 'NASDAQ:HSAI', isBuy: true, qty: 150, price: 19.98, commission: 0, comment: '' },
        { id: 2, time: t0 + 300 * 86400000, symbol: 'NASDAQ:HSAI', isBuy: false, qty: 150.016796, price: 14.28, commission: 4.29, comment: '' },
      ],
    };
    const res = evaluateLedger(portfolio, metaMap, {});
    expect(res.holdings.find((h) => h.symbol === 'NASDAQ:HSAI')).toBeUndefined();
    const closed = res.closedHoldings.find((h) => h.symbol === 'NASDAQ:HSAI');
    expect(closed).toBeDefined();
    // Realizado = producido neto (150,016796 × 14,28 − 4,29) − base (150 ×
    // 19,98) − comisión ya incluida en el producido según convención del
    // motor (closedHolding descuenta comisiones del estado una vez más).
    const expected = 150.016796 * 14.28 - 4.29 - 150 * 19.98 - 4.29;
    expect(closed!.realizedGain).toBeCloseTo(expected, 2);
  });

  it('closes the position when a full sell leaves negligible broker-rounding dust (CRDO regression)', () => {
    const t0 = Date.UTC(2026, 5, 16, 13, 30, 0);
    const t1 = Date.UTC(2026, 6, 29, 13, 30, 0);
    const t2 = Date.UTC(2026, 8, 2, 13, 30, 0);
    const t3 = Date.UTC(2026, 11, 14, 19, 42, 0);
    const portfolio: Portfolio = {
      ...buildSeedPortfolio(),
      trades: [
        { id: 1, time: t0, symbol: 'NASDAQ:CRDO', isBuy: true, qty: 8.119465, price: 245.94, commission: 0, comment: '' },
        { id: 2, time: t1, symbol: 'NASDAQ:CRDO', isBuy: true, qty: 7.101844, price: 180.08, commission: 0, comment: '' },
        { id: 3, time: t2, symbol: 'NASDAQ:CRDO', isBuy: true, qty: 3.091, price: 162.14, commission: 0, comment: '' },
        { id: 4, time: t3, symbol: 'NASDAQ:CRDO', isBuy: false, qty: 18.312279123, price: 86.7101, commission: 3.18, comment: '' },
      ],
    };

    const res = evaluateLedger(portfolio, metaMap, {
      'NASDAQ:CRDO': {
        symbol: 'NASDAQ:CRDO',
        price: 86.71,
        prevClose: 88,
        change: -1.29,
        changePct: -1.47,
        currency: 'USD',
      },
    });
    expect(res.holdings.find((h) => h.symbol === 'NASDAQ:CRDO')).toBeUndefined();
    const closed = res.closedHoldings.find((h) => h.symbol === 'NASDAQ:CRDO');
    expect(closed).toBeDefined();
    expect(closed!.qty).toBe(0);
    expect(closed!.value).toBe(0);

    const totalCost = 8.119465 * 245.94 + 7.101844 * 180.08 + 3.091 * 162.14;
    const saleNet = 18.312279123 * 86.7101 - 3.18;
    // Closed holding subtracts commissions once more per ledger convention.
    expect(closed!.realizedGain).toBeCloseTo(saleNet - totalCost - 3.18, 2);

    const series = buildPortfolioSeries(
      portfolio,
      {
        'NASDAQ:CRDO': [
          [t0 / 1000, 245.94],
          [t1 / 1000, 180.08],
          [t2 / 1000, 162.14],
          [t3 / 1000, 86.71],
        ],
        'SP:SPX': [
          [t0 / 1000, 5400],
          [t3 / 1000, 6000],
        ],
      },
      {},
      'SP:SPX'
    );
    const lastDay = series.daily[series.daily.length - 1];
    expect(lastDay.holdingsValue).toBe(0);
  });

  it('does NOT discard genuine small crypto, crashed stocks, or partial sales as dust', () => {
    const t0 = 1_700_000_000_000;
    const portfolio: Portfolio = {
      ...buildSeedPortfolio(),
      trades: [
        { id: 1, time: t0, symbol: 'BINANCE:BTCUSDT', isBuy: true, qty: 0.001, price: 80000, commission: 0, comment: '' },
        { id: 2, time: t0, symbol: 'NASDAQ:CRASH', isBuy: true, qty: 10, price: 50, commission: 0, comment: '' },
        { id: 3, time: t0, symbol: 'NASDAQ:PART', isBuy: true, qty: 10, price: 20, commission: 0, comment: '' },
        { id: 4, time: t0 + 86400000, symbol: 'NASDAQ:PART', isBuy: false, qty: 9.5, price: 25, commission: 0, comment: '' },
      ],
    };
    const res = evaluateLedger(portfolio, metaMap, {
      'BINANCE:BTCUSDT': { symbol: 'BINANCE:BTCUSDT', price: 80000, prevClose: 80000, change: 0, changePct: 0, currency: 'USD' },
      'NASDAQ:CRASH': { symbol: 'NASDAQ:CRASH', price: 0.002, prevClose: 0.002, change: 0, changePct: 0, currency: 'USD' },
      'NASDAQ:PART': { symbol: 'NASDAQ:PART', price: 25, prevClose: 25, change: 0, changePct: 0, currency: 'USD' },
    });

    expect(res.holdings.find((h) => h.symbol === 'BINANCE:BTCUSDT')?.qty).toBeCloseTo(0.001, 6);
    expect(res.holdings.find((h) => h.symbol === 'NASDAQ:CRASH')?.qty).toBe(10);
    expect(res.holdings.find((h) => h.symbol === 'NASDAQ:PART')?.qty).toBeCloseTo(0.5, 6);
  });

  it('computes Morningstar-style Fair Value and 10/20Y Monte Carlo projections', () => {
    const fv = computeFairValue({
      symbol: 'NASDAQ:NVDA',
      currentPrice: 221.97,
      targetMeanPrice: 328.72,
      freeCashflow: 41.81e9,
      sharesOutstanding: 24.15e9,
      revenueGrowth: 0.35,
      grossMargins: 0.746,
      operatingMargins: 0.662,
      returnOnEquity: 1.17,
      forwardPE: 13.95,
      beta: 2.21,
    });
    expect(fv.fairValue).toBeGreaterThan(200);
    expect(fv.moat).toBe('Wide');

    const proj = runPortfolioProjection({
      horizonYears: 20,
      initialCapital: 180719.71,
      monthlyContribution: 1000,
      baseCagrPct: 12,
    });
    expect(proj.points.length).toBe(21);
    expect(proj.summary20Y.base).toBeGreaterThan(proj.summary10Y.base);
    expect(proj.summary20Y.mcP90).toBeGreaterThan(proj.summary20Y.mcP10);
  });
});
