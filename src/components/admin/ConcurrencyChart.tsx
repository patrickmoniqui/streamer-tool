import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConcurrencyPoint, DashboardRange } from '../../lib/adminAnalytics';

const HEIGHT = 260;
const MARGIN = { top: 16, right: 92, bottom: 30, left: 40 };

const SERIES = [
  { key: 'overlays', label: 'Live overlays', className: 'is-overlays' },
  { key: 'owners', label: 'Live streamers', className: 'is-owners' },
] as const;

type SeriesKey = (typeof SERIES)[number]['key'];

/** Whole-number axis scale with about four ticks. */
function niceScale(value: number): { max: number; step: number } {
  if (value <= 4) return { max: 4, step: 1 };
  const rough = value / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const normalized = rough / magnitude;
  const step = Math.max(
    1,
    (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10) * magnitude,
  );
  const roundedStep = Number.isInteger(step) ? step : Math.ceil(step);
  return { max: Math.ceil(value / roundedStep) * roundedStep, step: roundedStep };
}

function formatTick(t: number, range: DashboardRange): string {
  const date = new Date(t);
  if (range === '1h' || range === '24h') {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function formatBucket(t: number, bucketMs: number): string {
  const options: Intl.DateTimeFormatOptions =
    bucketMs >= 3_600_000
      ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
      : { hour: 'numeric', minute: '2-digit' };
  return new Date(t).toLocaleString([], options);
}

/** Splits the series wherever buckets are missing so gaps read as "no data", not zero. */
function segments(points: ConcurrencyPoint[], bucketMs: number): ConcurrencyPoint[][] {
  const result: ConcurrencyPoint[][] = [];
  for (const point of points) {
    const current = result[result.length - 1];
    const previous = current?.[current.length - 1];
    if (!current || !previous || point.t - previous.t > bucketMs * 1.5) result.push([point]);
    else current.push(point);
  }
  return result;
}

export function ConcurrencyChart({
  points,
  bucketMs,
  range,
  rangeMs,
  endAt,
}: {
  points: ConcurrencyPoint[];
  bucketMs: number;
  range: DashboardRange;
  rangeMs: number;
  endAt: number;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(260, entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const startAt = endAt - rangeMs;
  const innerWidth = width - MARGIN.left - MARGIN.right;
  const innerHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const scale = niceScale(Math.max(0, ...points.map((point) => Math.max(point.overlays, point.owners))));
  const maxValue = scale.max;
  const x = (t: number) => MARGIN.left + ((t - startAt) / rangeMs) * innerWidth;
  const y = (value: number) => MARGIN.top + innerHeight - (value / maxValue) * innerHeight;
  const yTicks = Array.from({ length: Math.round(maxValue / scale.step) + 1 }, (_, index) => index * scale.step);
  const xTickCount = width < 560 ? 3 : 6;
  const xTicks = Array.from({ length: xTickCount + 1 }, (_, index) => startAt + (rangeMs * index) / xTickCount);
  const parts = useMemo(() => segments(points, bucketMs), [points, bucketMs]);
  const last = points[points.length - 1];

  const linePath = (key: SeriesKey, part: ConcurrencyPoint[]) =>
    part.map((point, index) => `${index ? 'L' : 'M'}${x(point.t).toFixed(1)},${y(point[key]).toFixed(1)}`).join('');
  const areaPath = (part: ConcurrencyPoint[]) =>
    `${linePath('overlays', part)}L${x(part[part.length - 1].t).toFixed(1)},${y(0)}L${x(part[0].t).toFixed(1)},${y(0)}Z`;

  function onPointerMove(event: React.PointerEvent<SVGRectElement>) {
    if (!points.length) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const t = startAt + ((event.clientX - bounds.left) / bounds.width) * rangeMs;
    let nearest = 0;
    for (let index = 1; index < points.length; index += 1) {
      if (Math.abs(points[index].t - t) < Math.abs(points[nearest].t - t)) nearest = index;
    }
    setHoverIndex(nearest);
  }

  const hovered = hoverIndex === null ? null : points[hoverIndex];
  const tooltipLeft = hovered ? Math.min(Math.max(x(hovered.t), 90), width - 90) : 0;

  // Direct labels at the line ends; nudge apart when the two values are close.
  let overlaysLabelY = last ? y(last.overlays) : 0;
  let ownersLabelY = last ? y(last.owners) : 0;
  if (last && Math.abs(overlaysLabelY - ownersLabelY) < 16) {
    // Overlays are always >= streamers, so overlays take the upper slot.
    const middle = Math.min((overlaysLabelY + ownersLabelY) / 2, MARGIN.top + innerHeight - 8);
    overlaysLabelY = middle - 8;
    ownersLabelY = middle + 8;
  }

  return (
    <div className="ops-chart">
      <div className="ops-legend" aria-hidden="true">
        {SERIES.map((series) => (
          <span key={series.key} className={`ops-legend-item ${series.className}`}>
            <i />
            {series.label}
          </span>
        ))}
      </div>

      <div className="ops-chart-plot" ref={wrapRef}>
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={`Live overlays and live streamers over the last ${range}. Peak ${Math.max(0, ...points.map((point) => point.overlays))} overlays.`}
        >
          {yTicks.map((tick) => (
            <g key={tick}>
              <line className="ops-grid" x1={MARGIN.left} x2={MARGIN.left + innerWidth} y1={y(tick)} y2={y(tick)} />
              <text className="ops-axis-label" x={MARGIN.left - 8} y={y(tick) + 4} textAnchor="end">
                {tick}
              </text>
            </g>
          ))}
          {xTicks.map((tick, index) => (
            <text
              key={tick}
              className="ops-axis-label"
              x={x(tick)}
              y={HEIGHT - 8}
              textAnchor={index === 0 ? 'start' : index === xTicks.length - 1 ? 'end' : 'middle'}
            >
              {formatTick(tick, range)}
            </text>
          ))}

          {parts.map((part) => (
            <g key={part[0].t}>
              <path className="ops-area is-overlays" d={areaPath(part)} />
              <path className="ops-line is-owners" d={linePath('owners', part)} />
              <path className="ops-line is-overlays" d={linePath('overlays', part)} />
              {part.length === 1 ? (
                <circle className="ops-dot is-overlays" cx={x(part[0].t)} cy={y(part[0].overlays)} r={4} />
              ) : null}
            </g>
          ))}

          {last ? (
            <>
              <text className="ops-direct-label" x={x(last.t) + 8} y={overlaysLabelY + 4}>
                {last.overlays} overlays
              </text>
              <text className="ops-direct-label" x={x(last.t) + 8} y={ownersLabelY + 4}>
                {last.owners} streamers
              </text>
            </>
          ) : null}

          {hovered ? (
            <g pointerEvents="none">
              <line className="ops-crosshair" x1={x(hovered.t)} x2={x(hovered.t)} y1={MARGIN.top} y2={MARGIN.top + innerHeight} />
              <circle className="ops-dot is-owners" cx={x(hovered.t)} cy={y(hovered.owners)} r={4.5} />
              <circle className="ops-dot is-overlays" cx={x(hovered.t)} cy={y(hovered.overlays)} r={4.5} />
            </g>
          ) : null}

          <rect
            className="ops-hit-area"
            x={MARGIN.left}
            y={MARGIN.top}
            width={innerWidth}
            height={innerHeight}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHoverIndex(null)}
          />
        </svg>

        {hovered ? (
          <div className="ops-tooltip" style={{ left: tooltipLeft }} role="status">
            <p className="ops-tooltip-time">{formatBucket(hovered.t, bucketMs)}</p>
            {SERIES.map((series) => (
              <p key={series.key} className={`ops-tooltip-row ${series.className}`}>
                <i />
                <span>{series.label}</span>
                <strong>{hovered[series.key]}</strong>
              </p>
            ))}
            {bucketMs > 60_000 ? <p className="ops-tooltip-note">Peak in this interval</p> : null}
          </div>
        ) : null}

        {!points.length ? (
          <p className="ops-chart-empty">
            No samples in this range yet. The Worker records one every minute once the cron trigger is deployed.
          </p>
        ) : null}
      </div>

      {points.length ? (
        <details className="ops-table-toggle">
          <summary>Show as table</summary>
          <div className="admin-table-wrap ops-table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Live overlays</th>
                  <th>Live streamers</th>
                </tr>
              </thead>
              <tbody>
                {[...points].reverse().map((point) => (
                  <tr key={point.t}>
                    <td>{formatBucket(point.t, bucketMs)}</td>
                    <td>{point.overlays}</td>
                    <td>{point.owners}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </div>
  );
}
