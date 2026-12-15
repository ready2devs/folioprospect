import React from 'react';
import { useAppStore } from '@/store';
import type { CurrencyCode } from '@shared/engine/types';
import {
  Sun,
  Moon,
  Plus,
  Globe,
  Briefcase,
  LineChart,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { BrandMark } from '@/components/ui/BrandMark';

export const TopBar: React.FC = () => {
  const {
    theme,
    toggleTheme,
    currency,
    setCurrency,
    pricingMode,
    setPricingMode,
    rightState,
    setRightState,
    setSearchOpen,
    openAddModal,
    refreshAll,
    loading,
    nwSettings,
    persistenceMode,
  } = useAppStore();

  const isTvLabel = nwSettings?.labelStyle === 'tv';
  const isLocalHost =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

  return (
    <header
      className="topbar"
      style={{
        gap: 10,
        overflow: 'hidden',
      }}
    >
      {/* 1. GRUPO IZQUIERDO: MARCA + NAVEGACIÓN DE ESTADOS MINIMALISTA */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
        <div
          className="brand"
          onClick={() => setRightState('market')}
          title="Ir a Inicio / Mercado (Estado 1)"
          style={{ flexShrink: 0 }}
        >
          <BrandMark size={28} />
          <span className="brand-title">
            Folio<span style={{ color: '#10B981' }}>Prospect</span>
          </span>
        </div>

        {/* Conmutador rápido de los 3 estados del Panel Derecho */}
        <nav className="seg-group" aria-label="Modo de vista principal" style={{ flexShrink: 0 }}>
          <button
            type="button"
            className={`seg-btn ${rightState === 'market' ? 'active' : ''}`}
            onClick={() => setRightState('market')}
            style={{ padding: '4px 9px', fontSize: 11.5 }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Globe size={12} /> Mercado
            </span>
          </button>
          <button
            type="button"
            className={`seg-btn ${rightState === 'portfolio' ? 'active' : ''}`}
            onClick={() => setRightState('portfolio')}
            style={{ padding: '4px 9px', fontSize: 11.5 }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Briefcase size={12} /> {isTvLabel ? 'Portafolio TV' : 'Portafolio'}
            </span>
          </button>
          <button
            type="button"
            className={`seg-btn ${rightState === 'asset' ? 'active' : ''}`}
            onClick={() => setRightState('asset')}
            style={{ padding: '4px 9px', fontSize: 11.5 }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <LineChart size={12} /> Activo & Fair Value
            </span>
          </button>
          <button
            type="button"
            className={`seg-btn ${rightState === 'optimizer' ? 'active' : ''}`}
            onClick={() => setRightState('optimizer')}
            style={{ padding: '4px 9px', fontSize: 11.5 }}
            title="Optimizador de cartera: scores, rotaciones y riesgo/beneficio"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Sparkles size={12} /> Optimizador
            </span>
          </button>
        </nav>
      </div>

      {/* 2. GRUPO DERECHO: BADGE DB (SOLO LOCALHOST), MODO DE PRECIOS, DIVISA, +OPERACIÓN, ACTUALIZAR, TEMA */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
        {isLocalHost && persistenceMode && (
          <span
            className="mono"
            title={
              persistenceMode === 'kv'
                ? 'Conectado en vivo a la base de producción (Upstash Redis). Todo cambio impacta en Vercel.'
                : 'Modo aislado local (data/db.json). Tus pruebas no modifican producción. Usá npm run db:pull para traer datos de la web.'
            }
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '3px 7px',
              borderRadius: 6,
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.02em',
              whiteSpace: 'nowrap',
              flexShrink: 0,
              border:
                persistenceMode === 'kv'
                  ? '1px solid rgba(245, 158, 11, 0.45)'
                  : '1px solid rgba(56, 189, 248, 0.35)',
              background:
                persistenceMode === 'kv'
                  ? 'rgba(245, 158, 11, 0.12)'
                  : 'rgba(56, 189, 248, 0.1)',
              color: persistenceMode === 'kv' ? '#FBBF24' : '#38BDF8',
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: persistenceMode === 'kv' ? '#F59E0B' : '#38BDF8',
                flexShrink: 0,
              }}
            />
            {persistenceMode === 'kv' ? 'PROD DB' : 'DB Local'}
          </span>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => setSearchOpen(true)}
          title="Buscar activo (Ctrl+K)"
          aria-label="Buscar activo"
          style={{ padding: '5px 8px' }}
        >
          <Search size={13} />
        </button>

        {/* Toggle Live vs Snapshot con punto verde pulsante */}
        <div className="seg-group" title="Mercado en vivo cada 15s vs Snapshot estático original">
          <button
            type="button"
            className={`seg-btn ${pricingMode === 'live' ? 'active' : ''}`}
            onClick={() => setPricingMode('live')}
            style={{
              padding: '4px 8px',
              fontSize: 11,
              fontWeight: 600,
              color: pricingMode === 'live' ? 'var(--pos-bright)' : undefined,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: pricingMode === 'live' ? '#10B981' : '#64748B',
                  boxShadow: pricingMode === 'live' ? '0 0 6px #10B981' : 'none',
                }}
              />
              Live (15s)
            </span>
          </button>
          <button
            type="button"
            className={`seg-btn ${pricingMode === 'tv_snapshot' ? 'active' : ''}`}
            onClick={() => setPricingMode('tv_snapshot')}
            style={{ padding: '4px 8px', fontSize: 11 }}
          >
            Snapshot
          </button>
        </div>

        {/* Selector de Divisa Base: USD / ARS / EUR */}
        <div className="seg-group" aria-label="Selector de divisa base">
          {(['USD', 'ARS', 'EUR'] as CurrencyCode[]).map((c) => (
            <button
              key={c}
              type="button"
              className={`seg-btn mono ${currency === c ? 'active' : ''}`}
              onClick={() => setCurrency(c)}
              style={{ padding: '4px 7px', fontSize: 11 }}
            >
              {c}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => openAddModal('trade')}
          style={{ padding: '5px 10px', fontSize: 11.5 }}
        >
          <Plus size={13} /> Operación
        </button>

        <button
          type="button"
          className="btn"
          onClick={() => refreshAll()}
          title="Actualizar cotizaciones en vivo"
          style={{ padding: '5px 8px' }}
        >
          <RefreshCw size={13} className={loading ? 'spin' : ''} />
        </button>

        <button
          type="button"
          className="btn"
          onClick={toggleTheme}
          title={theme === 'dark' ? 'Cambiar a Tema Claro' : 'Cambiar a Tema Oscuro'}
          aria-label="Cambiar tema"
          style={{ padding: '5px 8px' }}
        >
          {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
        </button>
      </div>
    </header>
  );
};