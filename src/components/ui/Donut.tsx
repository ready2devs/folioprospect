import React from 'react';
import type { DistributionRow } from '@shared/engine/types';

interface DonutProps {
  rows: DistributionRow[];
  totalCount: number;
  centerSubtitle?: string;
  /** Texto central alternativo (ej. % del segmento elegido); si falta, el conteo. */
  centerTitle?: string;
  size?: number;
  /** Clave del segmento elegido; el resto se atenúa. */
  selectedKey?: string | null;
  /** Al tocar un segmento. Sin esto, la dona es solo visual. */
  onSelect?: (row: DistributionRow) => void;
}

export const Donut: React.FC<DonutProps> = ({
  rows,
  totalCount,
  centerSubtitle = 'Total assets',
  centerTitle,
  size = 186,
  selectedKey = null,
  onSelect,
}) => {
  const strokeWidth = 24;
  const r = (size - strokeWidth) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * r;

  let accumPct = 0;
  const segments = rows.map((row) => {
    const pct = Math.max(0, row.allocation) / 100;
    const dash = pct * circumference;
    const gap = circumference - dash;
    const offset = -accumPct * circumference;
    accumPct += pct;
    return { row, dash, gap, offset };
  });

  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke="var(--border-subtle)"
          strokeWidth={strokeWidth}
        />
        {segments.map(({ row, dash, gap, offset }) => {
          const isSelected = selectedKey === row.key;
          const dimmed = selectedKey != null && !isSelected;
          return (
            <circle
              key={row.key}
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={row.color}
              strokeWidth={isSelected ? strokeWidth + 6 : strokeWidth}
              strokeDasharray={`${Math.max(0, dash - 1.5)} ${gap + 1.5}`}
              strokeDashoffset={offset}
              transform={`rotate(-90 ${cx} ${cy})`}
              opacity={dimmed ? 0.25 : 1}
              style={{ transition: 'opacity 0.15s ease, stroke-width 0.15s ease' }}
            >
              <title>{`${row.label} · ${row.allocation.toFixed(2)}%`}</title>
            </circle>
          );
        })}
        {onSelect &&
          segments.map(({ row, dash, gap, offset }) => (
            <circle
              key={`hit-${row.key}`}
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke="transparent"
              strokeWidth={strokeWidth + 14}
              strokeDasharray={`${Math.max(0, dash)} ${gap}`}
              strokeDashoffset={offset}
              transform={`rotate(-90 ${cx} ${cy})`}
              role="button"
              tabIndex={0}
              aria-label={`Ver posiciones de ${row.label}`}
              aria-pressed={selectedKey === row.key}
              style={{ cursor: 'pointer', outline: 'none' }}
              onClick={() => onSelect(row)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(row);
                }
              }}
            >
              <title>{`${row.label} · ${row.allocation.toFixed(2)}%`}</title>
            </circle>
          ))}
      </svg>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          pointerEvents: 'none',
          padding: '0 34px',
          textAlign: 'center',
        }}
      >
        <div className="mono" style={{ fontSize: 24, fontWeight: 700, lineHeight: 1.1 }}>
          {centerTitle ?? totalCount}
        </div>
        <div
          style={{
            fontSize: 11,
            color: 'var(--text-secondary)',
            marginTop: 2,
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {centerSubtitle}
        </div>
      </div>
    </div>
  );
};
