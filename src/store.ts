import { create } from 'zustand';
import type {
  ArgFxQuote,
  ArgFxResponse,
  CurrencyCode,
  NwSettings,
  SubPortfolioDef,
  Trade,
  WatchlistItem,
} from '@shared/engine/types';
import { normalizeTradingViewSymbol } from '@shared/engine';
import {
  removeDef as removeSubPortfolioDefFromConfig,
  resolveSubPortfolioConfig,
  setAssignment as setSubPortfolioAssignment,
  setDefaultsDecision as setSubPortfolioDefaultsInConfig,
  upsertDef as upsertSubPortfolioDefInConfig,
} from '@shared/engine/subPortfolios';
import {
  addWatchlistItem as addWatchlistItemToConfig,
  reactivateWatchlistAlert as reactivateWatchlistAlertInConfig,
  removeWatchlistAlert as removeWatchlistAlertFromConfig,
  reorderWatchlistItem as reorderWatchlistItemInConfig,
  removeWatchlistItem as removeWatchlistItemFromConfig,
  resolveWatchlistConfig,
  upsertWatchlistAlert as upsertWatchlistAlertInConfig,
} from '@shared/engine/watchlist';
import type { WatchlistPriceAlert } from '@shared/engine/types';
import {
  api,
  type AssetDetailResponse,
  type MarketOverviewResponse,
  type PortfolioEvaluationResponse,
} from './api';
import {
  computeAssetOrigin,
  resolveAssetBackTarget,
  type MainView,
} from './backNavigation';
import { mergeAssetDetailPreservingExtras } from './assetDetailMerge';

export type { ArgFxQuote, ArgFxResponse, NwSettings };

export type RightPanelState = 'market' | 'portfolio' | 'asset' | 'optimizer' | 'watchlist';
export type PortfolioTab = 'overview' | 'holdings' | 'transactions' | 'analysis' | 'prospectiva';
export type MobileTab = 'holdings' | 'right';
/** Vista desde la que se abrió la ficha del activo: el «Volver» regresa ahí. */
export type AssetOrigin = Exclude<RightPanelState, 'asset'> | 'holdings';
/** Entrada libre de «Obtener más fondos» del Optimizador. */
export interface ManualFund {
  id: string;
  type: 'cash' | 'sell';
  symbol?: string;
  amountUsd: number;
}
export type AddModalTab = 'trade' | 'cash' | 'illiquid' | 'dividend' | 'csv';
export type CashModalTarget = 'ledger' | 'brokerCash' | 'reserveUsd';
/** Precarga de la pantalla de operación al venir del menú de un activo en cartera. */
export interface TradePrefill {
  side?: 'BUY' | 'SELL';
  /** Cantidad precargada (en Venta total = total de la posición existente). */
  qty?: number;
}
/** Destino del producido de una venta: ver `SaleProceedsDestination` en shared/engine/saleProceeds. */

const NW_STORAGE_KEY = 'fp.nwSettings.v1';

export const DEFAULT_NW_SETTINGS: NwSettings = {
  brokerCashUsd: 0,
  cashReserveUsd: 0,
  includeCryptoInCcl: false,
  cclOverride: null,
  mepOverride: null,
  cclBaseOverride: null,
  sellCommPct: 0.5,
  mepBuyCommPct: 0.5,
  mepSellCommPct: 0.5,
  fxDiffOverride: null,
};

export const DEFAULT_ARG_FX: ArgFxResponse = {
  cclRate: 1637.9,
  mepRate: 1553.6,
  ccl: { compra: 1637.9, venta: 1639.5 },
  mep: { compra: 1546.9, venta: 1553.6 },
  source: 'fallback',
  fetchedAt: Date.now(),
};

function loadNwSettings(): NwSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_NW_SETTINGS };
  try {
    const raw = window.localStorage.getItem(NW_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_NW_SETTINGS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_NW_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_NW_SETTINGS };
  }
}

function saveNwSettings(settings: NwSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(NW_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

// Sincronización de los ajustes NW entre dispositivos: el servidor guarda la
// última versión (con su updatedAt) y cada cliente conserva la suya en
// localStorage como caché. La marca de tiempo vive en una clave aparte para
// no cambiar el formato histórico de `fp.nwSettings.v1`.
const NW_META_KEY = 'fp.nwSettings.v1.meta';
const NW_PERSISTENCE_KEY = 'fp.nwSettings.v1.persistence';

function loadNwUpdatedAt(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = window.localStorage.getItem(NW_META_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return Number(parsed?.updatedAt) || 0;
  } catch {
    return 0;
  }
}

function saveNwUpdatedAt(updatedAt: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(NW_META_KEY, JSON.stringify({ updatedAt }));
  } catch {
    // ignore storage errors
  }
}

function loadNwPersistence(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(NW_PERSISTENCE_KEY);
  } catch {
    return null;
  }
}

function saveNwPersistence(mode: 'local' | 'kv'): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(NW_PERSISTENCE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

/**
 * Decides how `hydrateNwSettings` reconciles `localStorage` vs server `nwSettings`.
 * Switching between `local` and `kv` persistence on localhost never pushes stale
 * localStorage into production Redis.
 */
export function resolveNwHydrationAction(params: {
  serverStored: { data?: NwSettings; updatedAt?: number } | null;
  localTs: number;
  prevPersistence: string | null;
  currentPersistence: 'local' | 'kv' | null;
}): 'adopt_server' | 'push_local' | 'noop' {
  const { serverStored, localTs, prevPersistence, currentPersistence } = params;
  if (currentPersistence && prevPersistence && prevPersistence !== currentPersistence) {
    return serverStored?.data ? 'adopt_server' : 'noop';
  }
  if (!serverStored) {
    return 'push_local';
  }
  const serverTs = Number(serverStored.updatedAt) || 0;
  if (serverTs > localTs && serverStored.data) {
    return 'adopt_server';
  }
  if (localTs > serverTs) {
    return 'push_local';
  }
  return 'noop';
}

/** Mismo criterio de «móvil» que usa el layout (useIsMobile(1023)). */
function isMobileViewport(): boolean {
  return typeof window !== 'undefined' && window.innerWidth <= 1023;
}

function scrollTopOnMobile(): void {
  if (isMobileViewport()) {
    try {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      window.scrollTo(0, 0);
    }
  }
}

export interface AppState {
  theme: 'dark' | 'light';
  currency: CurrencyCode;
  fxRates: Record<CurrencyCode, number>;
  argFx: ArgFxResponse | null;
  nwSettings: NwSettings;
  persistenceMode: 'local' | 'kv' | null;
  pricingMode: 'tv_snapshot' | 'live';
  portfolioScope: 'personal' | 'overview';
  rightState: RightPanelState;
  portfolioTab: PortfolioTab;
  mobileTab: MobileTab;
  selectedSymbol: string;
  selectedAssetRange: string;
  benchmark: string;
  netOrGrossMode: 'net' | 'gross';
  searchOpen: boolean;
  addModalOpen: boolean;
  addModalTab: AddModalTab;
  cashModalTarget: CashModalTarget;
  addModalSymbol: string;
  addModalPrefill: TradePrefill | null;
  /** Transacción que se está MODIFICANDO desde el Libro Mayor, o null si
   *  la pantalla de operación está cargando una nueva. */
  addModalEditingTrade: Trade | null;
  /** Símbolo cuyo menú de acciones (Análisis / Agregar / Venta) está abierto, o null. */
  holdingMenuSymbol: string | null;
  /** El menú se abrió por long-press / clic derecho: debe mostrar enfocado la
   *  sección «Subcartera» (SPEC-005). */
  holdingMenuFocusTag: boolean;
  /** Filtro de la lista por subcartera (defId o '__general__'), o null. */
  subPortfolioFilter: string | null;
  loading: boolean;
  evaluation: PortfolioEvaluationResponse | null;
  optimizerData: import('./api').OptimizerResponse | null;
  optimizerLoading: boolean;
  marketData: MarketOverviewResponse | null;
  assetDetail: AssetDetailResponse | null;
  assetError: string | null;
  assetOrigin: AssetOrigin;
  /** Última vista principal (no ficha) mostrada en el panel derecho.
   *  Es el destino del «Volver» en escritorio cuando el origen fue la
   *  lista de posiciones: ahí la lista es el panel izquierdo siempre
   *  visible y el panel principal tiene que salir de la ficha (v12). */
  lastMainView: MainView;
  /** Ajustes del análisis del Optimizador: persisten al ir a una ficha y volver. */
  optDisabled: Set<string>;
  optManualFunds: ManualFund[];
  optAcceptedSug: string[];
  optSkippedSug: string[];
  optMobileStep: 1 | 2 | 3;
  /** Vista del Optimizador (R12): lectura esperada o prudente de la
   *  tabla y los indicadores. Presentación solamente. */
  optViewMode: 'esperada' | 'prudente';
  /** Orden de la tabla del Optimizador (R14, pedido del usuario):
   *  por velocidad de revalorización (default, el histórico) o por
   *  el score de la vista activa. Presentación solamente. */
  optSortMode: 'velocidad' | 'score';

  setTheme: (t: 'dark' | 'light') => void;
  toggleTheme: () => void;
  setCurrency: (c: CurrencyCode) => void;
  setPricingMode: (m: 'tv_snapshot' | 'live') => void;
  setPortfolioScope: (s: 'personal' | 'overview') => void;
  setRightState: (s: RightPanelState) => void;
  loadOptimizer: (force?: boolean) => Promise<void>;
  setPortfolioTab: (t: PortfolioTab) => void;
  setMobileTab: (t: MobileTab) => void;
  setOptDisabled: (u: Set<string> | ((p: Set<string>) => Set<string>)) => void;
  setOptManualFunds: (u: ManualFund[] | ((p: ManualFund[]) => ManualFund[])) => void;
  setOptAcceptedSug: (u: string[] | ((p: string[]) => string[])) => void;
  setOptSkippedSug: (u: string[] | ((p: string[]) => string[])) => void;
  setOptMobileStep: (s: 1 | 2 | 3) => void;
  setOptViewMode: (m: 'esperada' | 'prudente') => void;
  setOptSortMode: (m: 'velocidad' | 'score') => void;
  selectAsset: (symbol: string, range?: string) => Promise<void>;
  /** «Volver» de la ficha: regresa a la vista previa a la cadena de
   *  activos, en escritorio y en móvil por igual (v12). `isMobile`
   *  decide si el origen 'holdings' vuelve a la lista (móvil) o a la
   *  última vista principal (escritorio). */
  goBackFromAsset: (isMobile: boolean) => void;
  setBenchmark: (b: string) => Promise<void>;
  setNetOrGrossMode: (m: 'net' | 'gross') => void;
  setNwSettings: (patch: Partial<NwSettings>) => void;
  resetNwSettings: () => void;
  hydrateNwSettings: () => Promise<void>;
  syncNwSettingsToServer: (data: NwSettings, updatedAt: number) => Promise<void>;
  setSearchOpen: (open: boolean) => void;
  openAddModal: (
    tab?: AddModalTab,
    cashTarget?: CashModalTarget,
    symbol?: string,
    prefill?: TradePrefill | null
  ) => void;
  openEditTrade: (trade: Trade) => void;
  openHoldingMenu: (symbol: string, opts?: { focusTag?: boolean }) => void;
  closeHoldingMenu: () => void;
  /** Subcarteras (SPEC-005): operan sobre NwSettings vía setNwSettings, que
   *  ya persiste en localStorage y sincroniza al servidor. */
  setHoldingSubPortfolio: (symbol: string, defId: string | null) => void;
  upsertSubPortfolioDef: (def: SubPortfolioDef) => void;
  removeSubPortfolioDef: (defId: string) => void;
  /** v3: guarda la decisión del modal «Distribución por defecto». */
  setSubPortfolioDefaults: (defaultsConfirmed: boolean, autoDefaults: boolean) => void;
  setSubPortfolioFilter: (filter: string | null) => void;
  /** Watchlist (SPEC-006, enmienda v8): alta/baja de activos desde el
   *  panel; persisten en el acto vía setNwSettings. El alta devuelve
   *  false si el activo ya estaba (no se duplica). */
  addWatchlistItem: (item: WatchlistItem) => boolean;
  removeWatchlistItem: (ticker: string) => void;
  /** Reordena un activo dentro de su grupo al índice destino
   *  (arrastre con presión sostenida del modo edición, enmienda
   *  v9); persiste el orden completo una sola vez al soltar, como
   *  el alta/baja. */
  reorderWatchlistItem: (ticker: string, targetIndexInGroup: number) => void;
  /** Vista Watchlist (SPEC-006, enmienda v11): guarda el snapshot de
   *  siglas vistas (siembra o «Marcar vistos») y persiste en el acto. */
  setWatchlistSeenSiglas: (seen: Record<string, string>) => void;
  /** Alertas dentro de la app (enmienda v11): alta/edición (vuelve a
   *  estado activa), baja y re-activación de una disparada; el hook
   *  global guarda la lista ya evaluada cuando alguna se dispara. */
  upsertWatchlistAlert: (alert: WatchlistPriceAlert) => void;
  removeWatchlistAlert: (ticker: string) => void;
  reactivateWatchlistAlert: (ticker: string) => void;
  saveWatchlistAlerts: (alerts: WatchlistPriceAlert[]) => void;
  setCashModalTarget: (target: CashModalTarget) => void;
  closeAddModal: () => void;
  refreshAll: (background?: boolean) => Promise<void>;
}

export const useAppStore = create<AppState>((set, get) => ({
  theme: 'dark',
  currency: 'USD',
  fxRates: { USD: 1, ARS: 1185, EUR: 0.92 },
  argFx: DEFAULT_ARG_FX,
  nwSettings: loadNwSettings(),
  persistenceMode: null,
  pricingMode: 'live',
  portfolioScope: 'personal',
  rightState: 'market', // Estado 1 por defecto al iniciar según especificación
  portfolioTab: 'overview',
  mobileTab: 'holdings',
  selectedSymbol: 'NASDAQ:NVDA',
  selectedAssetRange: '1Y',
  benchmark: 'SP:SPX',
  netOrGrossMode: 'net',
  searchOpen: false,
  addModalOpen: false,
  addModalTab: 'trade',
  cashModalTarget: 'ledger',
  addModalSymbol: '',
  addModalPrefill: null,
  addModalEditingTrade: null,
  holdingMenuSymbol: null,
  holdingMenuFocusTag: false,
  subPortfolioFilter: null,
  loading: false,
  evaluation: null,
  optimizerData: null,
  optimizerLoading: false,
  marketData: null,
  assetDetail: null,
  assetError: null,
  assetOrigin: 'market',
  lastMainView: 'market',
  optDisabled: new Set(),
  optManualFunds: [],
  optAcceptedSug: [],
  optSkippedSug: [],
  optMobileStep: 1,
  optViewMode: 'esperada',
  optSortMode: 'velocidad',

  setTheme: (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    set({ theme });
  },
  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    set({ theme: next });
  },
  setCurrency: (currency) => set({ currency }),
  setPricingMode: async (pricingMode) => {
    set({ pricingMode, loading: true });
    const evaluation = await api.evaluatePortfolio(
      '2bb80f7315764422a5347e8d38503f4e',
      get().benchmark,
      pricingMode
    );
    set({ evaluation, loading: false });
  },
  setPortfolioScope: (portfolioScope) => {
    set({ portfolioScope, rightState: 'portfolio', mobileTab: 'right', lastMainView: 'portfolio' });
    scrollTopOnMobile();
  },
  setRightState: (rightState) => {
    set({
      rightState,
      mobileTab: 'right',
      // La última vista principal se sigue acá y en los setters que
      // fijan rightState por su cuenta (setPortfolioTab/Scope y
      // selectAsset): es el destino de respaldo del «Volver» (v12).
      ...(rightState !== 'asset' ? { lastMainView: rightState as MainView } : {}),
    });
    scrollTopOnMobile();
    if (rightState === 'optimizer' && !get().optimizerData) {
      void get().loadOptimizer();
    }
  },
  loadOptimizer: async (force = false) => {
    if (get().optimizerLoading) return;
    set({ optimizerLoading: true });
    try {
      const data = await api.getOptimizer(force);
      if (data) set({ optimizerData: data });
    } finally {
      set({ optimizerLoading: false });
    }
  },
  setPortfolioTab: (portfolioTab) => {
    set({ portfolioTab, rightState: 'portfolio', mobileTab: 'right', lastMainView: 'portfolio' });
    scrollTopOnMobile();
  },
  setMobileTab: (mobileTab) => {
    set({ mobileTab });
    scrollTopOnMobile();
  },
  setOptDisabled: (u) =>
    set({
      optDisabled:
        typeof u === 'function' ? (u as (p: Set<string>) => Set<string>)(get().optDisabled) : u,
    }),
  setOptManualFunds: (u) =>
    set({
      optManualFunds:
        typeof u === 'function'
          ? (u as (p: ManualFund[]) => ManualFund[])(get().optManualFunds)
          : u,
    }),
  setOptAcceptedSug: (u) =>
    set({
      optAcceptedSug:
        typeof u === 'function' ? (u as (p: string[]) => string[])(get().optAcceptedSug) : u,
    }),
  setOptSkippedSug: (u) =>
    set({
      optSkippedSug:
        typeof u === 'function' ? (u as (p: string[]) => string[])(get().optSkippedSug) : u,
    }),
  setOptMobileStep: (optMobileStep) => set({ optMobileStep }),
  setOptViewMode: (optViewMode) => set({ optViewMode }),
  setOptSortMode: (optSortMode: 'velocidad' | 'score') => set({ optSortMode }),
  selectAsset: async (symbol, range) => {
    const normSym = normalizeTradingViewSymbol(symbol);
    const r = range || get().selectedAssetRange || '1Y';
    // Origen de la navegación: el «Volver» de la ficha regresa a la
    // vista en la que estaba el usuario antes del primer activo de la
    // cadena. Lo decide computeAssetOrigin (v12): en móvil manda la
    // pestaña Cartera si es la vista actual; en escritorio manda
    // rightState, porque mobileTab es residual y sin significado
    // visual (con el criterio viejo, la primera ficha de la sesión
    // quedaba con origen 'holdings' viniera de donde viniera y su
    // «Volver» era un no-op en escritorio).
    const cur = get();
    const assetOrigin: AssetOrigin = computeAssetOrigin(cur, isMobileViewport());
    set({
      selectedSymbol: normSym,
      selectedAssetRange: r,
      rightState: 'asset',
      mobileTab: 'right',
      assetOrigin,
      // Al abandonar una vista principal queda registrada como última;
      // en cadena (ya en una ficha) no se toca.
      ...(cur.rightState !== 'asset'
        ? { lastMainView: cur.rightState as MainView }
        : {}),
      loading: true,
      assetError: null,
    });
    scrollTopOnMobile();
    try {
      const assetDetail = await api.getAssetDetail(normSym, r);
      // Validate the payload before storing it: an error/partial response
      // stored as-is used to crash AssetView and black-screen the whole app.
      if (
        !assetDetail ||
        !assetDetail.meta ||
        !assetDetail.quote ||
        typeof assetDetail.quote.price !== 'number' ||
        !Number.isFinite(assetDetail.quote.price)
      ) {
        set({
          assetDetail: null,
          assetError: `La fuente de datos no devolvió el detalle de ${normSym}.`,
          loading: false,
        });
        return;
      }
      set({
        assetDetail: mergeAssetDetailPreservingExtras(get().assetDetail, assetDetail),
        loading: false,
      });
    } catch {
      set({
        assetDetail: null,
        assetError: `No se pudo cargar el detalle de ${normSym}.`,
        loading: false,
      });
    }
  },
  goBackFromAsset: (isMobile) => {
    // Única lógica de vuelta de la ficha: la comparten el botón de
    // AssetView y la barra «Volver» móvil de App, así nunca divergen.
    const { assetOrigin, lastMainView } = get();
    const target = resolveAssetBackTarget(assetOrigin, lastMainView, isMobile);
    if (target.kind === 'holdings') {
      set({ mobileTab: 'holdings' });
      scrollTopOnMobile();
    } else {
      get().setRightState(target.view);
    }
  },
  setBenchmark: async (benchmark) => {
    set({ benchmark, loading: true });
    const evaluation = await api.evaluatePortfolio(
      '2bb80f7315764422a5347e8d38503f4e',
      benchmark,
      get().pricingMode
    );
    set({ evaluation, loading: false });
  },
  setNetOrGrossMode: (netOrGrossMode) => set({ netOrGrossMode }),
  setNwSettings: (patch) => {
    const next: NwSettings = { ...get().nwSettings, ...patch };
    saveNwSettings(next);
    const ts = Date.now();
    saveNwUpdatedAt(ts);
    set({ nwSettings: next });
    void get().syncNwSettingsToServer(next, ts);
  },
  resetNwSettings: () => {
    const next: NwSettings = { ...DEFAULT_NW_SETTINGS };
    saveNwSettings(next);
    const ts = Date.now();
    saveNwUpdatedAt(ts);
    set({ nwSettings: next });
    void get().syncNwSettingsToServer(next, ts);
  },
  syncNwSettingsToServer: async (data, updatedAt) => {
    try {
      const r = await fetch('/api/settings/nw', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data, updatedAt }),
      });
      if (!r.ok) return;
      const stored = await r.json();
      // Si otro dispositivo guardó algo más nuevo, el servidor lo conserva
      // y este cliente lo adopta.
      if (stored?.data && Number(stored.updatedAt) > updatedAt) {
        const adopted: NwSettings = { ...DEFAULT_NW_SETTINGS, ...stored.data };
        saveNwSettings(adopted);
        saveNwUpdatedAt(Number(stored.updatedAt));
        set({ nwSettings: adopted });
      }
    } catch {
      // Sin conexión: queda local; la próxima hidratación reintenta.
    }
  },
  hydrateNwSettings: async () => {
    let currentPersistence: 'local' | 'kv' | null = null;
    try {
      const hRes = await fetch('/api/health');
      if (hRes.ok) {
        const h = await hRes.json();
        if (h?.persistence === 'local' || h?.persistence === 'kv') {
          currentPersistence = h.persistence;
          set({ persistenceMode: currentPersistence });
        }
      }
    } catch {
      // Sin conexión: continúa con el modo actual
    }
    try {
      const prevPersistence = loadNwPersistence();
      const r = await fetch('/api/settings/nw');
      if (!r.ok) {
        if (currentPersistence) saveNwPersistence(currentPersistence);
        return;
      }
      const stored = await r.json();
      const localTs = loadNwUpdatedAt();
      const action = resolveNwHydrationAction({
        serverStored: stored,
        localTs,
        prevPersistence,
        currentPersistence,
      });
      if (action === 'adopt_server' && stored?.data) {
        const serverTs = Number(stored.updatedAt) || Date.now();
        const adopted: NwSettings = { ...DEFAULT_NW_SETTINGS, ...stored.data };
        saveNwSettings(adopted);
        saveNwUpdatedAt(serverTs);
        set({ nwSettings: adopted });
      } else if (action === 'push_local') {
        const ts = localTs || Date.now();
        if (!localTs) saveNwUpdatedAt(ts);
        void get().syncNwSettingsToServer(get().nwSettings, ts);
      }
      if (currentPersistence) saveNwPersistence(currentPersistence);
    } catch {
      // Sin conexión: se sigue con la caché local.
    }
  },
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  openAddModal: (tab = 'trade', cashTarget = 'ledger', symbol, prefill) =>
    set({
      addModalOpen: true,
      addModalTab: tab,
      cashModalTarget: cashTarget,
      addModalSymbol: symbol ? normalizeTradingViewSymbol(symbol) : '',
      addModalPrefill: tab === 'trade' ? (prefill ?? null) : null,
      addModalEditingTrade: null,
      holdingMenuSymbol: null,
      holdingMenuFocusTag: false,
    }),
  openEditTrade: (trade) =>
    set({
      addModalOpen: true,
      addModalTab: 'trade',
      cashModalTarget: 'ledger',
      addModalSymbol: normalizeTradingViewSymbol(trade.symbol),
      addModalPrefill: null,
      addModalEditingTrade: trade,
      holdingMenuSymbol: null,
      holdingMenuFocusTag: false,
    }),
  openHoldingMenu: (symbol, opts) =>
    set({
      holdingMenuSymbol: normalizeTradingViewSymbol(symbol),
      holdingMenuFocusTag: Boolean(opts?.focusTag),
    }),
  closeHoldingMenu: () => set({ holdingMenuSymbol: null, holdingMenuFocusTag: false }),
  setHoldingSubPortfolio: (symbol, defId) => {
    const config = resolveSubPortfolioConfig(get().nwSettings);
    const next = setSubPortfolioAssignment(
      config,
      normalizeTradingViewSymbol(symbol),
      defId
    );
    get().setNwSettings({ subPortfolios: next });
  },
  upsertSubPortfolioDef: (def) => {
    const config = resolveSubPortfolioConfig(get().nwSettings);
    get().setNwSettings({
      subPortfolios: upsertSubPortfolioDefInConfig(config, def),
    });
  },
  removeSubPortfolioDef: (defId) => {
    const config = resolveSubPortfolioConfig(get().nwSettings);
    get().setNwSettings({
      subPortfolios: removeSubPortfolioDefFromConfig(config, defId),
    });
    if (get().subPortfolioFilter === defId) set({ subPortfolioFilter: null });
  },
  setSubPortfolioDefaults: (defaultsConfirmed, autoDefaults) => {
    const config = resolveSubPortfolioConfig(get().nwSettings);
    get().setNwSettings({
      subPortfolios: setSubPortfolioDefaultsInConfig(config, {
        defaultsConfirmed,
        autoDefaults,
      }),
    });
  },
  setSubPortfolioFilter: (subPortfolioFilter) => set({ subPortfolioFilter }),
  addWatchlistItem: (item) => {
    const config = resolveWatchlistConfig(get().nwSettings);
    const res = addWatchlistItemToConfig(config, item);
    if (!res.added) return false;
    get().setNwSettings({ watchlist: res.config });
    return true;
  },
  removeWatchlistItem: (ticker) => {
    const config = resolveWatchlistConfig(get().nwSettings);
    const next = removeWatchlistItemFromConfig(config, ticker);
    if (next.items.length === config.items.length) return;
    get().setNwSettings({ watchlist: next });
  },
  reorderWatchlistItem: (ticker, targetIndexInGroup) => {
    const config = resolveWatchlistConfig(get().nwSettings);
    const next = reorderWatchlistItemInConfig(config, ticker, targetIndexInGroup);
    if (next === config) return; // mismo puesto, borde o ticker inexistente
    get().setNwSettings({ watchlist: next });
  },
  setWatchlistSeenSiglas: (seen) => {
    const config = resolveWatchlistConfig(get().nwSettings);
    get().setNwSettings({ watchlist: { ...config, seenSiglas: seen } });
  },
  upsertWatchlistAlert: (alert) => {
    const config = resolveWatchlistConfig(get().nwSettings);
    const next = upsertWatchlistAlertInConfig(config, alert);
    if (next === config) return; // alerta inválida
    get().setNwSettings({ watchlist: next });
  },
  removeWatchlistAlert: (ticker) => {
    const config = resolveWatchlistConfig(get().nwSettings);
    const next = removeWatchlistAlertFromConfig(config, ticker);
    if (next === config) return;
    get().setNwSettings({ watchlist: next });
  },
  reactivateWatchlistAlert: (ticker) => {
    const config = resolveWatchlistConfig(get().nwSettings);
    const next = reactivateWatchlistAlertInConfig(config, ticker);
    if (next === config) return;
    get().setNwSettings({ watchlist: next });
  },
  saveWatchlistAlerts: (alerts) => {
    const config = resolveWatchlistConfig(get().nwSettings);
    get().setNwSettings({ watchlist: { ...config, alerts } });
  },
  setCashModalTarget: (cashModalTarget) => set({ cashModalTarget }),
  closeAddModal: () =>
    set({
      addModalOpen: false,
      addModalSymbol: '',
      addModalPrefill: null,
      addModalEditingTrade: null,
    }),
  refreshAll: async (background = false) => {
    if (!background) set({ loading: true });
    try {
      const getArgFxSafe = async (): Promise<ArgFxResponse> => {
        try {
          const apiAny = api as Record<string, any>;
          if (typeof apiAny.getArgFx === 'function') {
            const res = await apiAny.getArgFx();
            if (res && typeof res.cclRate === 'number' && typeof res.mepRate === 'number') {
              return res;
            }
          }
          const r = await fetch('/api/fx/ar');
          if (r.ok) {
            const data = await r.json();
            if (data && typeof data.cclRate === 'number' && typeof data.mepRate === 'number') {
              return data;
            }
          }
        } catch {
          // fallback
        }
        return get().argFx ?? DEFAULT_ARG_FX;
      };

      const [fxRates, rawEvaluation, marketData, argFx] = await Promise.all([
        api.getFx(),
        api.evaluatePortfolio(
          '2bb80f7315764422a5347e8d38503f4e',
          get().benchmark,
          get().pricingMode
        ),
        api.getMarketOverview(),
        getArgFxSafe(),
      ]);

      // evaluatePortfolio already handles desync + live crypto patching
      const evaluation = rawEvaluation;

      set({ fxRates, evaluation, marketData, argFx, loading: false });
      if (get().rightState === 'asset') {
        const assetDetail = await api.getAssetDetail(
          get().selectedSymbol,
          get().selectedAssetRange
        );
        // Only replace the current detail with a valid payload; a failed
        // background refresh must not wipe a good screen (or crash it).
        // Un payload válido pero degradado (sin Finviz) tampoco puede
        // borrar ratios ya conocidos: se fusiona sobre el detalle actual.
        if (
          assetDetail &&
          assetDetail.meta &&
          assetDetail.quote &&
          typeof assetDetail.quote.price === 'number' &&
          Number.isFinite(assetDetail.quote.price)
        ) {
          set({
            assetDetail: mergeAssetDetailPreservingExtras(get().assetDetail, assetDetail),
          });
        }
      }
    } catch {
      set({ loading: false });
    }
  },
}));
