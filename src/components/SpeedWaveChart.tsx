import React, { useMemo, useState } from 'react';
import { SpeedSample } from '../shared/protocol';

interface SpeedWaveChartProps {
  samples: SpeedSample[];
  active: boolean;
  failed?: boolean;
  ariaLabel?: string;
}

/**
 * Smooth cubic-bezier area chart with accent fill (#EFFF4F) for live transfers
 * and an interactive dark tooltip (#161616) showing exact MB/s on hover/tap.
 */
export const SpeedWaveChart: React.FC<SpeedWaveChartProps> = ({
  samples,
  active,
  failed = false,
  ariaLabel = 'Transfer speed graph',
}) => {
  const safeSamples = useMemo(() => {
    if (samples.length >= 2) return samples;
    const val = samples[0]?.mbps ?? 0;
    return [
      { label: '0s', mbps: val },
      { label: 'Now', mbps: val },
    ];
  }, [samples]);

  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const width = 280;
  const height = 74;
  const padTop = 18;
  const padBottom = 6;
  const padX = 4;

  const { linePath, areaPath, points } = useMemo(() => {
    const maxVal = Math.max(50, ...safeSamples.map((s) => s.mbps)) * 1.12;
    const usableW = width - padX * 2;
    const usableH = height - padTop - padBottom;

    const pts = safeSamples.map((s, idx) => {
      const x = padX + (idx / Math.max(1, safeSamples.length - 1)) * usableW;
      const y = padTop + usableH - (s.mbps / maxVal) * usableH;
      return { x, y, ...s };
    });

    // Smooth Catmull-Rom / cubic Bezier midpoint path
    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const midX = (p0.x + p1.x) / 2;
      d += ` C ${midX.toFixed(1)} ${p0.y.toFixed(1)}, ${midX.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
    }

    const last = pts[pts.length - 1];
    const area = `${d} L ${last.x.toFixed(1)} ${height} L ${pts[0].x.toFixed(1)} ${height} Z`;

    return { linePath: d, areaPath: area, points: pts };
  }, [safeSamples]);

  const activeIdx =
    selectedIndex !== null && selectedIndex < points.length
      ? selectedIndex
      : points.length - 1;
  const focusPt = points[activeIdx];
  const fillColor = active ? '#EFFF4F' : failed ? '#A8382D' : '#8B8C89';
  const fillOpacity = active ? 0.92 : failed ? 0.14 : 0.18;
  const strokeColor = failed ? '#A8382D' : '#161616';

  // Clamp tooltip x inside SVG bounds so it never clips
  const tooltipLeftPct = Math.min(82, Math.max(18, (focusPt.x / width) * 100));

  const handlePointer = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    let closest = 0;
    let minDist = Infinity;
    points.forEach((pt, idx) => {
      const dist = Math.abs(pt.x - relX);
      if (dist < minDist) {
        minDist = dist;
        closest = idx;
      }
    });
    setSelectedIndex(closest);
  };

  return (
    <div
      className="relative w-full rounded-[16px] bg-[#EAEAE3] overflow-hidden pt-2"
      aria-label={ariaLabel}
      role="img"
      onMouseLeave={() => setSelectedIndex(null)}
    >
      {/* Floating dark tooltip (#161616) matching design spec */}
      <div
        className="pointer-events-none absolute top-2 z-10 -translate-x-1/2 rounded-full bg-[#161616] px-2.5 py-0.5 text-[11px] font-medium text-white tabular-nums whitespace-nowrap transition-[left] duration-150"
        style={{ left: `${tooltipLeftPct}%` }}
      >
        {focusPt.mbps.toFixed(1)} MB/s
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="block w-full h-[74px] cursor-crosshair touch-pan-y"
        onMouseMove={handlePointer}
        onClick={handlePointer}
      >
        {/* Subtle horizontal baseline guide */}
        <line
          x1={0}
          y1={height - 6}
          x2={width}
          y2={height - 6}
          stroke="#3A3A36"
          strokeOpacity={0.14}
          strokeWidth={1}
        />

        {/* Area fill (accent #EFFF4F only when actively transferring) */}
        <path d={areaPath} fill={fillColor} fillOpacity={fillOpacity} />

        {/* Wavy line stroke */}
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />

        {/* Vertical guide & point indicator */}
        <line
          x1={focusPt.x}
          y1={focusPt.y}
          x2={focusPt.x}
          y2={height}
          stroke="#161616"
          strokeOpacity={0.22}
          strokeDasharray="2 3"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        <circle
          cx={focusPt.x}
          cy={focusPt.y}
          r={4}
          fill={active ? '#EFFF4F' : '#FFFFFF'}
          stroke={strokeColor}
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
};
