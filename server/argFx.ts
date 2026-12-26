import type { ArgFxResponse } from '../shared/engine/types.js';

let cachedArgFx: { value: ArgFxResponse; expiresAt: number } | null = null;
// Último par CCL/MEP que pasó el control de cordura: respaldo preferido
// antes que las constantes fijas si ambas fuentes fallan o vienen rotas.
let lastSaneArgFx: ArgFxResponse | null = null;

// Brecha compra/venta máxima aceptable, como fracción del precio medio.
// Una cotización sana de CCL/MEP tiene spread de centavos a ~1%; el
// 2026-12-24 dolarapi empezó a publicar MEP compra 1.597 / venta 1.928,8
// (spread ~19% del medio, repetido 24/25/26-dic), un dato roto de feriado
// que inflaba la diferencia de cambio a un negativo ridículo. Por encima
// de este umbral la cotización se descarta como rota.
export const MAX_QUOTE_SPREAD = 0.03;

// Precio medio de una cotización compra/venta, o null si está rota:
// valores no positivos/no finitos, venta < compra, o spread absurdo.
export function quoteMid(compra: number, venta: number): number | null {
  if (!Number.isFinite(compra) || !Number.isFinite(venta)) return null;
  if (compra <= 100 || venta <= 100 || venta < compra) return null;
  const mid = (compra + venta) / 2;
  if ((venta - compra) / mid > MAX_QUOTE_SPREAD) return null;
  return mid;
}

// Cordura del par: el MEP no puede valer materialmente más que el CCL
// (el CCL incluye el costo de sacar los dólares del país; históricamente
// MEP < CCL, con convergencias ocasionales). Un MEP > CCL +2% es dato roto.
export function isSaneFxPair(cclRate: number, mepRate: number): boolean {
  return (
    Number.isFinite(cclRate) &&
    Number.isFinite(mepRate) &&
    cclRate > 100 &&
    mepRate > 100 &&
    mepRate <= cclRate * 1.02
  );
}

const FALLBACK_ARG_FX: Omit<ArgFxResponse, 'fetchedAt'> = {
  ccl: { compra: 1637.9, venta: 1639.5 },
  mep: { compra: 1546.9, venta: 1553.6 },
  // Precios medios, consistentes con el criterio aplicado a las fuentes.
  cclRate: 1638.7,
  mepRate: 1550.25,
  source: 'fallback',
};

function accept(result: ArgFxResponse, now: number): ArgFxResponse {
  cachedArgFx = { value: result, expiresAt: now + 60_000 };
  lastSaneArgFx = result;
  return result;
}

export async function fetchArgFxRates(): Promise<ArgFxResponse> {
  const now = Date.now();
  if (cachedArgFx && cachedArgFx.expiresAt > now) {
    return cachedArgFx.value;
  }

  // Primary source: DolarApi (CCL + MEP in parallel).
  // cclRate/mepRate son el PRECIO MEDIO (compra+venta)/2 de cada uno:
  // antes se mezclaban lados (CCL compra, MEP venta) y eso solo ya
  // sesgaba la diferencia de cambio. Si alguna cotización viene rota
  // (spread absurdo) o el par no es cuerdo, no se acepta dolarapi y se
  // cae a la fuente secundaria.
  try {
    const [cclRes, mepRes] = await Promise.all([
      fetch('https://dolarapi.com/v1/dolares/contadoconliqui', {
        signal: AbortSignal.timeout(3500),
      }),
      fetch('https://dolarapi.com/v1/dolares/bolsa', {
        signal: AbortSignal.timeout(3500),
      }),
    ]);

    if (cclRes.ok && mepRes.ok) {
      const [cclJson, mepJson]: [any, any] = await Promise.all([
        cclRes.json(),
        mepRes.json(),
      ]);

      const cclCompra = Number(cclJson?.compra || cclJson?.venta);
      const cclVenta = Number(cclJson?.venta || cclJson?.compra);
      const mepCompra = Number(mepJson?.compra || mepJson?.venta);
      const mepVenta = Number(mepJson?.venta || mepJson?.compra);

      const cclRate = quoteMid(cclCompra, cclVenta);
      const mepRate = quoteMid(mepCompra, mepVenta);

      if (cclRate !== null && mepRate !== null && isSaneFxPair(cclRate, mepRate)) {
        return accept(
          {
            ccl: {
              compra: cclCompra,
              venta: cclVenta,
              updatedAt: cclJson?.fechaActualizacion,
            },
            mep: {
              compra: mepCompra,
              venta: mepVenta,
              updatedAt: mepJson?.fechaActualizacion,
            },
            cclRate,
            mepRate,
            source: 'dolarapi',
            fetchedAt: now,
          },
          now
        );
      }
      // Cotización rota: seguir a CriptoYa en vez de publicar el dato malo.
    }
  } catch {
    // Fallback to CriptoYa below
  }

  // Secondary source: CriptoYa (precio único por tipo de cambio, ya es
  // un valor medio de mercado; igual pasa el control de cordura del par).
  try {
    const cyRes = await fetch('https://criptoya.com/api/dolar', {
      signal: AbortSignal.timeout(3500),
    });
    if (cyRes.ok) {
      const cyJson: any = await cyRes.json();
      const cclPrice = Number(
        cyJson?.ccl?.al30?.ci?.price ||
          cyJson?.ccl?.gd30?.ci?.price ||
          cyJson?.ccl?.al30?.['24hs']?.price ||
          cyJson?.ccl?.price ||
          cyJson?.ccl
      );
      const mepPrice = Number(
        cyJson?.mep?.al30?.ci?.price ||
          cyJson?.mep?.gd30?.ci?.price ||
          cyJson?.mep?.al30?.['24hs']?.price ||
          cyJson?.mep?.price ||
          cyJson?.mep
      );

      if (isSaneFxPair(cclPrice, mepPrice)) {
        return accept(
          {
            ccl: { compra: cclPrice, venta: cclPrice },
            mep: { compra: mepPrice, venta: mepPrice },
            cclRate: cclPrice,
            mepRate: mepPrice,
            source: 'criptoya',
            fetchedAt: now,
          },
          now
        );
      }
    }
  } catch {
    // Respaldo final abajo
  }

  // Ambas fuentes fallaron o vinieron rotas: preferir el último par
  // cuerdo conocido antes que las constantes fijas, para no mover la
  // diferencia de cambio con un salto artificial.
  if (lastSaneArgFx) {
    const stale: ArgFxResponse = { ...lastSaneArgFx, fetchedAt: now };
    cachedArgFx = { value: stale, expiresAt: now + 30_000 };
    return stale;
  }

  const fallback: ArgFxResponse = {
    ...FALLBACK_ARG_FX,
    fetchedAt: now,
  };
  cachedArgFx = { value: fallback, expiresAt: now + 30_000 };
  return fallback;
}
