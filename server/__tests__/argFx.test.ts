import { describe, expect, it } from 'vitest';
import { isSaneFxPair, quoteMid } from '../argFx.js';

describe('quoteMid (precio medio + control de cordura)', () => {
  it('devuelve el precio medio de una cotización sana', () => {
    expect(quoteMid(1748.8, 1751.3)).toBeCloseTo(1750.05, 2);
  });

  it('descarta la cotización rota de dolarapi del 2026-12-24 (MEP 1.597 / 1.928,8)', () => {
    expect(quoteMid(1597, 1928.8)).toBeNull();
  });

  it('descarta venta menor que compra y valores inválidos', () => {
    expect(quoteMid(1750, 1740)).toBeNull();
    expect(quoteMid(0, 1750)).toBeNull();
    expect(quoteMid(Number.NaN, 1750)).toBeNull();
  });
});

describe('isSaneFxPair', () => {
  it('acepta el par realista CCL > MEP', () => {
    expect(isSaneFxPair(1758.49, 1664.79)).toBe(true);
  });

  it('rechaza MEP materialmente arriba del CCL (dato roto)', () => {
    expect(isSaneFxPair(1748.8, 1928.8)).toBe(false);
  });
});
