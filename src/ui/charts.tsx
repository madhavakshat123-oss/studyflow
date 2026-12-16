import { useEffect, useRef, useState, type ReactNode } from 'react';

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

const niceMax = (v: number) => {
  if (v <= 0) return 60;
  const steps = [30, 60, 120, 180, 240, 300, 600, 900, 1200, 1800, 2400, 3000, 6000, 12000, 30000, 60000];
  return steps.find((s) => s >= v) ?? Math.ceil(v / 60000) * 60000;
};

export interface BarDatum {
  label: string;
  value: number;
  target?: number;
  tip: ReactNode;
}

/** Bars for actual minutes, with a thin tick for the target. One axis, minutes shown as hours. */
export function BarChart({ data, color = '#338ced', height = 180, fmt }: { data: BarDatum[]; color?: string; height?: number; fmt: (v: number) => string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const padL = 40;
  const padB = 22;
  const padT = 8;
  const max = niceMax(Math.max(...data.map((x) => Math.max(x.value, x.target ?? 0))));
  const plotW = width - padL;
  const plotH = height - padB - padT;
  const slot = plotW / data.length;
  const bw = Math.max(4, Math.min(28, slot * 0.58));
  const y = (v: number) => padT + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(data.length / Math.floor(plotW / 44));
  return (
    <div ref={ref} style={{ position: 'relative' }} onMouseLeave={() => setHover(null)}>
      <svg className="chart" width={width} height={height} role="img" aria-label="Bar chart">
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid-line" x1={padL} x2={width} y1={y(t)} y2={y(t)} />
            <text x={padL - 8} y={y(t) + 4} textAnchor="end">
              {fmt(t)}
            </text>
          </g>
        ))}
        {data.map((dt, i) => {
          const cx = padL + slot * i + slot / 2;
          const h = Math.max(0, plotH - (y(dt.value) - padT));
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)}>
              <rect x={cx - slot / 2} y={padT} width={slot} height={plotH} fill="transparent" />
              {dt.value > 0 && <path d={roundedTop(cx - bw / 2, y(dt.value), bw, h, Math.min(4, bw / 2))} fill={color} opacity={hover == null || hover === i ? 1 : 0.55} />}
              {dt.target != null && dt.target > 0 && <line x1={cx - bw / 2 - 3} x2={cx + bw / 2 + 3} y1={y(dt.target)} y2={y(dt.target)} stroke="#f5f5f7" strokeWidth={2} strokeLinecap="round" opacity={0.75} />}
              {i % labelEvery === 0 && (
                <text x={cx} y={height - 6} textAnchor="middle">
                  {dt.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover != null && (
        <div className="tip" style={{ left: padL + slot * hover + slot / 2, top: Math.min(y(data[hover].value), y(data[hover].target ?? 0)) }}>
          {data[hover].tip}
        </div>
      )}
    </div>
  );
}

function roundedTop(x: number, y: number, w: number, h: number, r: number) {
  if (h <= r) return `M${x},${y + h}V${y}H${x + w}V${y + h}Z`;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** Single-series line with a crosshair tooltip. */
export function LineChart({ points, color = '#338ced', height = 170, fmt, tip }: { points: { label: string; value: number }[]; color?: string; height?: number; fmt: (v: number) => string; tip: (i: number) => ReactNode }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const padL = 44;
  const padB = 22;
  const padT = 10;
  const max = niceMax(Math.max(...points.map((p) => p.value)));
  const plotW = width - padL - 6;
  const plotH = height - padB - padT;
  const x = (i: number) => padL + (points.length <= 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v: number) => padT + plotH - (v / max) * plotH;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.value)}`).join('');
  const area = `${line}L${x(points.length - 1)},${y(0)}L${x(0)},${y(0)}Z`;
  const ticks = [0, max / 2, max];
  const onMove = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect();
    const rel = clientX - rect.left - padL;
    const i = Math.round((rel / plotW) * (points.length - 1));
    setHover(Math.max(0, Math.min(points.length - 1, i)));
  };
  return (
    <div ref={ref} style={{ position: 'relative' }} onMouseMove={(e) => onMove(e.clientX)} onTouchMove={(e) => onMove(e.touches[0].clientX)} onMouseLeave={() => setHover(null)}>
      <svg className="chart" width={width} height={height} role="img" aria-label="Line chart">
        <defs>
          <linearGradient id="lg-area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity="0.28" />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid-line" x1={padL} x2={width} y1={y(t)} y2={y(t)} />
            <text x={padL - 8} y={y(t) + 4} textAnchor="end">
              {fmt(t)}
            </text>
          </g>
        ))}
        <path d={area} fill="url(#lg-area)" />
        <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
        {[0, Math.floor((points.length - 1) / 2), points.length - 1].map((i) => (
          <text key={i} x={x(i)} y={height - 6} textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}>
            {points[i]?.label}
          </text>
        ))}
        {hover != null && (
          <>
            <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + plotH} stroke="rgba(255,255,255,.25)" />
            <circle cx={x(hover)} cy={y(points[hover].value)} r={4.5} fill={color} stroke="#1c1c1e" strokeWidth={2} />
          </>
        )}
      </svg>
      {hover != null && (
        <div className="tip" style={{ left: x(hover), top: y(points[hover].value) }}>
          {tip(hover)}
        </div>
      )}
    </div>
  );
}
