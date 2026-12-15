import type { ComputedHolding, DistributionRow, IlliquidAsset } from '@shared/engine/types';

export type DistributionTab = 'assets' | 'assetTypes' | 'sectors' | 'currency';

export interface DistributionMember {
  key: string;
  /** Símbolo de la posición líquida; null para efectivo / no líquidos. */
  symbol: string | null;
  ticker: string;
  name: string;
  value: number;
  /** % sobre el total del portafolio (misma base que la fila agrupada). */
  allocation: number;
  unrealizedGain: number;
  unrealizedPct: number | null;
  qty: number | null;
}

interface DistributionContext {
  portfolioCurrency?: string | null;
  illiquid?: IlliquidAsset[] | null;
  freeCash?: number | null;
}

/**
 * Posiciones que componen una fila de "Portfolio distribution".
 *
 * Replica en el cliente el agrupamiento de `groupMap` en
 * shared/engine/ledger.ts (sector con fallback 'Other', tipo de activo,
 * moneda del portafolio y las filas sintéticas 'Illiquid' / 'Cash' que el
 * motor agrega a cada agrupación), para poder desplegar el detalle sin
 * pedir datos nuevos al servidor.
 */
export function distributionMembers(
  tab: DistributionTab,
  row: Pick<DistributionRow, 'key' | 'value' | 'allocation'>,
  holdings: ComputedHolding[],
  ctx: DistributionContext = {}
): DistributionMember[] {
  // Total implícito de la agrupación, para expresar el % de portafolio de
  // los miembros que no traen allocation propio (no líquidos / efectivo).
  const groupTotal = row.allocation > 0 ? row.value / (row.allocation / 100) : 0;
  const pctOfPortfolio = (value: number) =>
    groupTotal > 0 ? (value / groupTotal) * 100 : 0;

  if (tab !== 'assets' && row.key === 'Illiquid') {
    return [...(ctx.illiquid || [])]
      .sort((a, b) => b.currentValue - a.currentValue)
      .map((item) => ({
        key: item.id,
        symbol: null,
        ticker: item.name,
        name: item.category,
        value: item.currentValue,
        allocation: pctOfPortfolio(item.currentValue),
        unrealizedGain: item.currentValue - item.costBasis,
        unrealizedPct:
          item.costBasis > 0
            ? ((item.currentValue - item.costBasis) / item.costBasis) * 100
            : null,
        qty: null,
      }));
  }

  if (tab !== 'assets' && row.key === 'Cash') {
    const freeCash = Number(ctx.freeCash) || 0;
    if (freeCash <= 0) return [];
    return [
      {
        key: 'Cash',
        symbol: null,
        ticker: 'CASH',
        name: 'Efectivo libre',
        value: freeCash,
        allocation: pctOfPortfolio(freeCash),
        unrealizedGain: 0,
        unrealizedPct: null,
        qty: null,
      },
    ];
  }

  const matches = (h: ComputedHolding): boolean => {
    switch (tab) {
      case 'assets':
        return h.symbol === row.key;
      case 'sectors':
        return (h.sector || 'Other') === row.key;
      case 'assetTypes':
        return h.assetType === row.key;
      case 'currency':
        return (ctx.portfolioCurrency || 'USD') === row.key;
    }
  };

  return holdings
    .filter(matches)
    .sort((a, b) => b.value - a.value)
    .map((h) => ({
      key: h.symbol,
      symbol: h.symbol,
      ticker: h.ticker,
      name: h.name,
      value: h.value,
      allocation: h.allocation,
      unrealizedGain: h.unrealizedGain.v,
      unrealizedPct: h.unrealizedGain.p,
      qty: h.qty,
    }));
}
