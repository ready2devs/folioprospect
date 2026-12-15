import { describe, expect, it } from 'vitest';
import { distributionMembers } from '../components/portfolio/distributionMembers';

const holding = (over: Record<string, unknown>) =>
  ({
    symbol: 'NASDAQ:NVDA',
    ticker: 'NVDA',
    name: 'NVIDIA',
    sector: 'Technology',
    assetType: 'Stock',
    qty: 10,
    value: 1000,
    allocation: 10,
    unrealizedGain: { v: 100, p: 11.1 },
    ...over,
  }) as any;

const holdings = [
  holding({}),
  holding({
    symbol: 'NASDAQ:MU',
    ticker: 'MU',
    name: 'Micron',
    value: 3000,
    allocation: 30,
    unrealizedGain: { v: -50, p: -1.6 },
  }),
  holding({
    symbol: 'NASDAQ:GOOG',
    ticker: 'GOOG',
    name: 'Alphabet',
    sector: 'Communication Services',
    value: 2000,
    allocation: 20,
  }),
  holding({
    symbol: 'BINANCE:BTCUSDT',
    ticker: 'BTCUSDT',
    name: 'Bitcoin',
    sector: '',
    assetType: 'Crypto',
    value: 500,
    allocation: 5,
  }),
];

describe('distributionMembers', () => {
  it('sector: devuelve solo las posiciones del sector, ordenadas por valor', () => {
    const members = distributionMembers(
      'sectors',
      { key: 'Technology', value: 4000, allocation: 40 },
      holdings
    );
    expect(members.map((m) => m.ticker)).toEqual(['MU', 'NVDA']);
    expect(members[0].symbol).toBe('NASDAQ:MU');
    expect(members[0].allocation).toBe(30);
  });

  it('sector vacío cae en Other, igual que el motor', () => {
    const members = distributionMembers(
      'sectors',
      { key: 'Other', value: 500, allocation: 5 },
      holdings
    );
    expect(members.map((m) => m.ticker)).toEqual(['BTCUSDT']);
  });

  it('tipo de activo y moneda agrupan con la misma regla del motor', () => {
    expect(
      distributionMembers('assetTypes', { key: 'Crypto', value: 500, allocation: 5 }, holdings).map(
        (m) => m.ticker
      )
    ).toEqual(['BTCUSDT']);
    expect(
      distributionMembers(
        'currency',
        { key: 'USD', value: 6500, allocation: 65 },
        holdings,
        { portfolioCurrency: 'USD' }
      )
    ).toHaveLength(4);
    expect(
      distributionMembers(
        'currency',
        { key: 'ARS', value: 0, allocation: 0 },
        holdings,
        { portfolioCurrency: 'USD' }
      )
    ).toEqual([]);
  });

  it('assets: la fila es la posición misma', () => {
    const members = distributionMembers(
      'assets',
      { key: 'NASDAQ:GOOG', value: 2000, allocation: 20 },
      holdings
    );
    expect(members.map((m) => m.ticker)).toEqual(['GOOG']);
  });

  it('filas sintéticas Illiquid y Cash traen su detalle sin símbolo', () => {
    const illiquid = distributionMembers(
      'sectors',
      { key: 'Illiquid', value: 10000, allocation: 50 },
      holdings,
      {
        illiquid: [
          {
            id: 'casa',
            name: 'Casa',
            category: 'Real estate',
            costBasis: 8000,
            currentValue: 10000,
            currency: 'USD',
            annualYieldPct: 0,
            acquiredAt: 0,
          } as any,
        ],
      }
    );
    expect(illiquid).toHaveLength(1);
    expect(illiquid[0].symbol).toBeNull();
    expect(illiquid[0].allocation).toBeCloseTo(50);
    expect(illiquid[0].unrealizedGain).toBe(2000);

    const cash = distributionMembers(
      'sectors',
      { key: 'Cash', value: 250, allocation: 2.5 },
      holdings,
      { freeCash: 250 }
    );
    expect(cash.map((m) => m.ticker)).toEqual(['CASH']);
    expect(cash[0].allocation).toBeCloseTo(2.5);
  });
});
