import { useMemo, useState } from 'react';
import { BLOOD_TYPES, type BloodType } from '../types.ts';

export interface DonutSlice {
  id: string;
  label: string;
  value: number;
  color: string;
  textClass?: string;
}

interface AdminDonutChartProps {
  title: string;
  subtitle?: string;
  centerLabel: string;
  slices: DonutSlice[];
}

export function AdminDonutChart({
  title,
  subtitle,
  centerLabel,
  slices,
}: AdminDonutChartProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const total = useMemo(
    () => slices.reduce((sum, s) => sum + Math.max(0, s.value), 0),
    [slices]
  );

  const radius = 56;
  const circumference = 2 * Math.PI * radius;

  const segments = useMemo(() => {
    if (total <= 0) return [];
    let offset = 0;
    return slices
      .filter((s) => s.value > 0)
      .map((s) => {
        const fraction = s.value / total;
        const length = fraction * circumference;
        const seg = {
          ...s,
          fraction,
          length,
          offset,
        };
        offset += length;
        return seg;
      });
  }, [slices, total, circumference]);

  const activeSlice = hoveredId ? slices.find((s) => s.id === hoveredId) : null;
  const centerValue = activeSlice ? activeSlice.value : total;
  const activePct = activeSlice && total > 0 ? Math.round((activeSlice.value / total) * 100) : 0;
  const captionText = activeSlice ? `${activeSlice.label} (${activePct}%)` : centerLabel;

  const getBoldColorClass = (hex: string) => {
    switch (hex.toUpperCase()) {
      case '#DC2626':
        return 'text-[#DC2626] dark:text-[#F87171]';
      case '#0F766E':
        return 'text-[#0F766E] dark:text-[#2DD4BF]';
      case '#D97706':
        return 'text-[#B45309] dark:text-[#FBBF24]';
      case '#64748B':
        return 'text-[#475569] dark:text-[#CBD5E1]';
      case '#334155':
        return 'text-[#1E293B] dark:text-[#E2E8F0]';
      default:
        return '';
    }
  };

  const activeColorClass = activeSlice ? getBoldColorClass(activeSlice.color) : '';

  return (
    <div className="bh-bezel h-full">
      <div className="bh-card-shell rounded-[13px] overflow-hidden h-full flex flex-col">
        <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35]">
          <h2 className="text-sm sm:text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
            {title}
          </h2>
          {subtitle && (
            <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-0.5">{subtitle}</p>
          )}
        </div>

        <div className="p-5 flex-1 flex flex-col sm:flex-row items-center gap-6">
          <div className="w-44 shrink-0 flex flex-col items-center">
            <div className="relative w-40 h-40 flex items-center justify-center">
              <svg viewBox="0 0 148 148" className="w-full h-full -rotate-90">
                <circle
                  cx="74"
                  cy="74"
                  r={radius}
                  fill="none"
                  strokeWidth="18"
                  className="stroke-[#E6EAF0] dark:stroke-[#1B212A]"
                />
                {segments.map((seg) => {
                  const isHovered = hoveredId === seg.id;
                  return (
                    <circle
                      key={seg.id}
                      cx="74"
                      cy="74"
                      r={radius}
                      fill="none"
                      stroke={seg.color}
                      strokeWidth={isHovered ? 21 : 18}
                      strokeDasharray={`${Math.max(0, seg.length - 1.5)} ${circumference}`}
                      strokeDashoffset={-seg.offset}
                      className="transition-[stroke-width] duration-150 cursor-pointer"
                      onMouseEnter={() => setHoveredId(seg.id)}
                      onMouseLeave={() => setHoveredId(null)}
                    />
                  );
                })}
              </svg>
              <div className="absolute inset-0 flex items-center justify-center text-center px-3 pointer-events-none">
                <span className="text-3xl font-extrabold font-mono-tabular leading-none text-[#0F172A] dark:text-[#F8FAFC]">
                  {centerValue}
                </span>
              </div>
            </div>

            <div className="mt-2.5 min-h-[2.5rem] w-full flex items-center justify-center text-center px-1">
              {activeSlice ? (
                <span
                  className={`text-xs sm:text-[13px] font-extrabold leading-snug transition-colors duration-150 ${activeColorClass}`}
                  style={activeColorClass ? undefined : { color: activeSlice.color }}
                >
                  {captionText}
                </span>
              ) : (
                <span className="text-xs sm:text-[13px] font-bold text-[#334155] dark:text-[#CBD5E1] leading-snug">
                  {captionText}
                </span>
              )}
            </div>
          </div>

          <div className="flex-1 w-full space-y-2">
            {slices.map((s) => {
              const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
              const isHovered = hoveredId === s.id;
              return (
                <div
                  key={s.id}
                  onMouseEnter={() => setHoveredId(s.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border transition-colors cursor-pointer ${
                    isHovered
                      ? 'bg-[#F8FAFC] dark:bg-[#171C24] border-[#CBD5E1] dark:border-[#343E4E]'
                      : 'border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: s.color }}
                    />
                    <span className="text-xs font-medium text-[#0F172A] dark:text-[#F8FAFC] truncate">
                      {s.label}
                    </span>
                  </div>
                  <span className="text-xs font-mono-tabular font-semibold text-[#475569] dark:text-[#94A3B8] shrink-0">
                    <strong className="text-[#0F172A] dark:text-[#F8FAFC]">{s.value}</strong> ({pct}%)
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

interface BloodSupplyDemandPoint {
  bloodType: BloodType;
  stockUnits: number;
  demandUnits: number;
}

interface BloodSupplyDemandBarChartProps {
  data: BloodSupplyDemandPoint[];
  title?: string;
  subtitle?: string;
  stockLabel?: string;
  demandLabel?: string;
}

export function BloodSupplyDemandBarChart({
  data,
  title = 'Blood Bank Supply vs. Active Demand by Blood Type',
  subtitle = 'Compares live verified Blood Bank units in stock against open emergency requests & pending orders',
  stockLabel = 'Bank Stock',
  demandLabel = 'Active Demand',
}: BloodSupplyDemandBarChartProps) {
  const [hoveredBt, setHoveredBt] = useState<BloodType | null>(null);

  const maxVal = useMemo(() => {
    const highest = data.reduce(
      (max, d) => Math.max(max, d.stockUnits, d.demandUnits),
      0
    );
    return Math.max(4, Math.ceil(highest / 4) * 4);
  }, [data]);

  const hoveredPoint = hoveredBt ? data.find((d) => d.bloodType === hoveredBt) : null;

  return (
    <div className="bh-bezel">
      <div className="bh-card-shell rounded-[13px] overflow-hidden">
        <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
              {title}
            </h2>
            <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-0.5">
              {subtitle}
            </p>
          </div>

          <div className="flex items-center gap-4 text-xs">
            <span className="inline-flex items-center gap-1.5 text-[#0F172A] dark:text-[#F8FAFC] font-medium">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#0F766E] dark:bg-[#2DD4BF]" />
              {stockLabel}
            </span>
            <span className="inline-flex items-center gap-1.5 text-[#0F172A] dark:text-[#F8FAFC] font-medium">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#DC2626] dark:bg-[#F87171]" />
              {demandLabel}
            </span>
          </div>
        </div>

        <div className="p-5 space-y-4">
          <div className="h-56 w-full flex items-end gap-2 sm:gap-4 pt-6 pb-2 border-b border-[#E2E8F0] dark:border-[#232A35] relative">
            {/* Horizontal grid reference labels */}
            <div className="hidden sm:flex flex-col justify-between h-full text-[10px] font-mono-tabular text-[#94A3B8] dark:text-[#64748B] pr-1 select-none">
              <span>{maxVal}</span>
              <span>{Math.round(maxVal * 0.5)}</span>
              <span>0</span>
            </div>

            <div className="flex-1 h-full grid grid-cols-8 gap-1.5 sm:gap-3 items-end">
              {data.map((d) => {
                const stockPct = Math.round((d.stockUnits / maxVal) * 100);
                const demandPct = Math.round((d.demandUnits / maxVal) * 100);
                const active = hoveredBt === d.bloodType;
                return (
                  <div
                    key={d.bloodType}
                    onMouseEnter={() => setHoveredBt(d.bloodType)}
                    onMouseLeave={() => setHoveredBt(null)}
                    className={`h-full flex flex-col justify-end items-center rounded-lg px-1 pt-2 transition-colors cursor-pointer ${
                      active ? 'bg-[#F8FAFC] dark:bg-[#171C24]' : ''
                    }`}
                  >
                    <div className="flex-1 w-full flex items-end justify-center gap-1 sm:gap-1.5 pb-1">
                      <div className="flex flex-col items-center justify-end h-full flex-1 max-w-[16px]">
                        <span className="text-[9px] font-mono-tabular font-semibold text-[#0F766E] dark:text-[#2DD4BF] mb-0.5">
                          {d.stockUnits > 0 ? d.stockUnits : ''}
                        </span>
                        <div
                          className="w-full rounded-t bg-[#0F766E] dark:bg-[#2DD4BF] transition-[height] duration-150"
                          style={{ height: `${Math.max(d.stockUnits > 0 ? 4 : 0, stockPct)}%` }}
                        />
                      </div>
                      <div className="flex flex-col items-center justify-end h-full flex-1 max-w-[16px]">
                        <span className="text-[9px] font-mono-tabular font-semibold text-[#DC2626] dark:text-[#F87171] mb-0.5">
                          {d.demandUnits > 0 ? d.demandUnits : ''}
                        </span>
                        <div
                          className="w-full rounded-t bg-[#DC2626] dark:bg-[#F87171] transition-[height] duration-150"
                          style={{ height: `${Math.max(d.demandUnits > 0 ? 4 : 0, demandPct)}%` }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* X-axis blood type pills */}
          <div className="flex items-center gap-2 sm:gap-4">
            <div className="hidden sm:block w-5" />
            <div className="flex-1 grid grid-cols-8 gap-1.5 sm:gap-3 text-center">
              {BLOOD_TYPES.map((bt) => (
                <button
                  key={bt}
                  type="button"
                  onMouseEnter={() => setHoveredBt(bt)}
                  onMouseLeave={() => setHoveredBt(null)}
                  className={`py-1 rounded text-xs font-display font-extrabold transition-colors ${
                    hoveredBt === bt
                      ? 'text-[#DC2626] dark:text-[#F87171]'
                      : 'text-[#0F172A] dark:text-[#F8FAFC]'
                  }`}
                >
                  {bt}
                </button>
              ))}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] text-xs flex flex-wrap items-center justify-between gap-2 font-mono-tabular">
            {hoveredPoint ? (
              <>
                <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  {hoveredPoint.bloodType} Inventory Balance
                </span>
                <span className="text-[#475569] dark:text-[#94A3B8]">
                  Stock: <strong className="text-[#0F766E] dark:text-[#2DD4BF]">{hoveredPoint.stockUnits}</strong> units · Demand:{' '}
                  <strong className="text-[#DC2626] dark:text-[#F87171]">{hoveredPoint.demandUnits}</strong> units
                </span>
              </>
            ) : (
              <span className="text-[#64748B] dark:text-[#94A3B8]">
                Hover over any blood type column to inspect exact Bank Stock vs. Active Demand units.
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface ActivityTrendDay {
  dateKey: string;
  label: string;
  requests: number;
  donations: number;
  orders: number;
}

interface ActivityTrendLineChartProps {
  days30: ActivityTrendDay[];
  titlePrefix?: string;
  subtitle?: string;
  seriesLabels?: {
    donations: string;
    requests: string;
    orders: string;
  };
}

export function ActivityTrendLineChart({
  days30,
  titlePrefix = 'Platform Activity Trends',
  subtitle = 'Daily activity across completed pledges, emergency blood requests, and Blood Bank Buy/Exchange orders',
  seriesLabels = {
    donations: 'Donations',
    requests: 'Requests',
    orders: 'Bank Orders',
  },
}: ActivityTrendLineChartProps) {
  const [windowDays, setWindowDays] = useState<14 | 30>(14);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const visibleDays = useMemo(
    () => (windowDays === 14 ? days30.slice(-14) : days30),
    [days30, windowDays]
  );

  const width = 760;
  const height = 210;
  const padX = 28;
  const padY = 18;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const maxY = useMemo(() => {
    const m = visibleDays.reduce(
      (best, d) => Math.max(best, d.requests, d.donations, d.orders),
      0
    );
    return Math.max(3, m);
  }, [visibleDays]);

  const toX = (idx: number) =>
    visibleDays.length <= 1 ? padX : padX + (idx / (visibleDays.length - 1)) * plotW;
  const toY = (val: number) => padY + plotH - (val / maxY) * plotH;

  const buildPath = (key: 'donations' | 'requests' | 'orders') =>
    visibleDays
      .map((d, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(d[key]).toFixed(1)}`)
      .join(' ');

  const buildAreaPath = (key: 'donations' | 'requests' | 'orders') => {
    if (visibleDays.length === 0) return '';
    const line = buildPath(key);
    const lastX = toX(visibleDays.length - 1).toFixed(1);
    const baseY = (padY + plotH).toFixed(1);
    return `${line} L ${lastX} ${baseY} L ${padX} ${baseY} Z`;
  };

  const activePoint = hoverIndex !== null ? visibleDays[hoverIndex] : visibleDays[visibleDays.length - 1];

  return (
    <div className="bh-bezel">
      <div className="bh-card-shell rounded-[13px] overflow-hidden">
        <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
              {titlePrefix} ({windowDays}-Day Graph)
            </h2>
            <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-0.5">
              {subtitle}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-3 text-[11px] font-semibold">
              <span className="inline-flex items-center gap-1.5 text-[#0F172A] dark:text-[#F8FAFC]">
                <span className="w-2.5 h-2.5 rounded-full bg-[#0F766E] dark:bg-[#2DD4BF]" />
                {seriesLabels.donations}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#0F172A] dark:text-[#F8FAFC]">
                <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626] dark:bg-[#F87171]" />
                {seriesLabels.requests}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#0F172A] dark:text-[#F8FAFC]">
                <span className="w-2.5 h-2.5 rounded-full bg-[#D97706] dark:bg-[#FBBF24]" />
                {seriesLabels.orders}
              </span>
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-lg">
              {([14, 30] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => {
                    setWindowDays(days);
                    setHoverIndex(null);
                  }}
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold transition-colors duration-150 ${
                    windowDays === days
                      ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                      : 'border border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                  }`}
                >
                  {days}d
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="p-5 space-y-3">
          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              className="w-full h-52 min-w-[460px] select-none"
              onMouseLeave={() => setHoverIndex(null)}
            >
              {/* Horizontal reference lines */}
              {[0, 0.5, 1].map((ratio) => {
                const y = padY + plotH * ratio;
                const val = Math.round(maxY * (1 - ratio));
                return (
                  <g key={ratio}>
                    <line
                      x1={padX}
                      y1={y}
                      x2={width - padX}
                      y2={y}
                      className="stroke-[#E2E8F0] dark:stroke-[#232A35]"
                      strokeDasharray="3 3"
                    />
                    <text
                      x={4}
                      y={y + 3}
                      fontSize="10"
                      className="fill-[#94A3B8] dark:fill-[#64748B]"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {val}
                    </text>
                  </g>
                );
              })}

              {/* Subtle area fills */}
              <path d={buildAreaPath('requests')} fill="#DC2626" fillOpacity="0.08" />
              <path d={buildAreaPath('donations')} fill="#0F766E" fillOpacity="0.09" />
              <path d={buildAreaPath('orders')} fill="#D97706" fillOpacity="0.08" />

              {/* Lines */}
              <path
                d={buildPath('requests')}
                fill="none"
                stroke="#DC2626"
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <path
                d={buildPath('donations')}
                fill="none"
                stroke="#0F766E"
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <path
                d={buildPath('orders')}
                fill="none"
                stroke="#D97706"
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />

              {/* Hover guide + interactive columns */}
              {hoverIndex !== null && (
                <line
                  x1={toX(hoverIndex)}
                  y1={padY}
                  x2={toX(hoverIndex)}
                  y2={padY + plotH}
                  className="stroke-[#94A3B8] dark:stroke-[#475569]"
                  strokeWidth="1"
                />
              )}

              {visibleDays.map((d, idx) => {
                const cx = toX(idx);
                const isActive = hoverIndex === idx;
                return (
                  <g key={d.dateKey}>
                    {isActive && (
                      <>
                        <circle cx={cx} cy={toY(d.requests)} r="4" fill="#DC2626" />
                        <circle cx={cx} cy={toY(d.donations)} r="4" fill="#0F766E" />
                        <circle cx={cx} cy={toY(d.orders)} r="4" fill="#D97706" />
                      </>
                    )}
                    {(idx === 0 ||
                      idx === visibleDays.length - 1 ||
                      idx % Math.max(2, Math.floor(visibleDays.length / 5)) === 0) && (
                      <text
                        x={cx}
                        y={height - 2}
                        textAnchor="middle"
                        fontSize="10"
                        className="fill-[#64748B] dark:fill-[#94A3B8]"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {d.label}
                      </text>
                    )}
                    <rect
                      x={cx - plotW / (visibleDays.length * 2)}
                      y={0}
                      width={plotW / Math.max(1, visibleDays.length)}
                      height={height}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHoverIndex(idx)}
                    />
                  </g>
                );
              })}
            </svg>
          </div>

          {activePoint && (
            <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] text-xs flex flex-wrap items-center justify-between gap-2 font-mono-tabular">
              <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                {hoverIndex !== null ? activePoint.label : `Latest (${activePoint.label})`}
              </span>
              <div className="flex flex-wrap items-center gap-4 text-[#475569] dark:text-[#94A3B8]">
                <span>
                  {seriesLabels.donations}:{' '}
                  <strong className="text-[#0F766E] dark:text-[#2DD4BF]">{activePoint.donations}</strong>
                </span>
                <span>
                  {seriesLabels.requests}:{' '}
                  <strong className="text-[#DC2626] dark:text-[#F87171]">{activePoint.requests}</strong>
                </span>
                <span>
                  {seriesLabels.orders}:{' '}
                  <strong className="text-[#D97706] dark:text-[#FBBF24]">{activePoint.orders}</strong>
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
