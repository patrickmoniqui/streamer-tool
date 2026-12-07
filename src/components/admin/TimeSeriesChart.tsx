import { useEffect, useMemo, useRef, useState } from 'react';
import type { DashboardRange } from '../../lib/adminAnalytics';

const HEIGHT = 260;
const MARGIN = { top: 16, right: 104, bottom: 30, left: 40 };
/** Below this width the line-end labels drop their unit to leave room for the plot. */
const NARROW_WIDTH = 520;
const LABEL_GAP = 15;

/** A series value may be missing (null/undefined): drawn as a gap, shown as "—". */
export type TimePoint = { t: number } & Record<string, number | null | undefined>;

function has(point: TimePoint, key: string): boolean {
  return typeof point[key] === 'number';
}

function show(point: TimePoint, key: string): string {
  return has(point, key) ? (point[key] as number).toLocaleString() : '—';
}

export interface ChartSeries {
  key: string;
  label: string;
  /** Short word for the line-end label, e.g. "overlays". */
  unit: string;
  /** CSS class carrying the series colour, e.g. "is-series-1". */
  className: string;
}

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
  if (bucketMs >= 86_400_000) {
    return new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  }
  const options: Intl.DateTimeFormatOptions =
    bucketMs >= 3_600_000
      ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
      : { hour: 'numeric', minute: '2-digit' };
  return new Date(t).toLocaleString([], options);
}

function formatAxisValue(value: number): string {
  return value >= 10_000 ? `${Math.round(value / 1000)}k` : value.toLocaleString();
}

/** Splits the series wherever buckets are missing so gaps read as "no data", not zero. */
function segments(points: TimePoint[], bucketMs: number): TimePoint[][] {
  const result: TimePoint[][] = [];
  for (const point of points) {
    const current = result[result.length - 1];
    const previous = current?.[current.length - 1];
    if (!current || !previous || point.t - previous.t > bucketMs * 1.5) result.push([point]);
    else current.push(point);
  }
  return result;
}

/** Spreads line-end labels so none sit closer than LABEL_GAP, keeping their order. */
function spreadLabels(targets: number[], top: number, bottom: number): number[] {
  const order = targets.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < order.length; i += 1) {
    order[i].y = Math.max(order[i].y, order[i - 1].y + LABEL_GAP);
  }
  const overflow = order.length ? order[order.length - 1].y - bottom : 0;
  if (overflow > 0) {
    for (const item of order) item.y -= overflow;
  }
  for (let i = order.length - 2; i >= 0; i -= 1) {
    order[i].y = Math.min(order[i].y, order[i + 1].y - LABEL_GAP);
  }
  const result: number[] = [];
  for (const item of order) result[item.index] = Math.max(top, item.y);
  return result;
}

export function TimeSeriesChart({
  points,
  series,
  areaKey,
  bucketMs,
  range,
  rangeMs,
  endAt,
  ariaLabel,
  emptyText,
  aggregateNote,
  formatTime,
}: {
  points: TimePoint[];
  series: readonly ChartSeries[];
  /** Series drawn with a soft fill under the line. */
  areaKey?: string;
  bucketMs: number;
  range: DashboardRange;
  rangeMs: number;
  endAt: number;
  ariaLabel: string;
  emptyText: string;
  /** Tooltip footnote when one point stands for several minutes. */
  aggregateNote?: string;
  /** Overrides the tooltip/table time label, e.g. a calendar day. */
  formatTime?: (t: number) => string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.floor(entry.contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const narrow = width < NARROW_WIDTH;
  // On a phone, more than two end labels just pile up; the legend and tooltip cover it.
  const showEndLabels = !narrow || series.length <= 2;
  const margin = narrow ? { ...MARGIN, right: showEndLabels ? 40 : 14, left: 32 } : MARGIN;
  const startAt = endAt - rangeMs;
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const highest = Math.max(0, ...points.flatMap((point) => series.map((item) => (point[item.key] as number) ?? 0)));
  const scale = niceScale(highest);
  const x = (t: number) => margin.left + ((t - startAt) / rangeMs) * innerWidth;
  const y = (value: number) => MARGIN.top + innerHeight - (value / scale.max) * innerHeight;
  const yTicks = Array.from({ length: Math.round(scale.max / scale.step) + 1 }, (_, index) => index * scale.step);
  const xTickCount = width < 400 ? 2 : width < 560 ? 3 : 6;
  const xTicks = Array.from({ length: xTickCount + 1 }, (_, index) => startAt + (rangeMs * index) / xTickCount);
  const parts = useMemo(() => segments(points, bucketMs), [points, bucketMs]);
  const last = points[points.length - 1];

  const linePath = (key: string, part: TimePoint[]) => {
    let path = '';
    let drawing = false;
    for (const point of part) {
      if (!has(point, key)) {
        drawing = false;
        continue;
      }
      path += `${drawing ? 'L' : 'M'}${x(point.t).toFixed(1)},${y(point[key] as number).toFixed(1)}`;
      drawing = true;
    }
    return path;
  };
  const areaPath = (key: string, part: TimePoint[]) =>
    `${linePath(key, part)}L${x(part[part.length - 1].t).toFixed(1)},${y(0)}L${x(part[0].t).toFixed(1)},${y(0)}Z`;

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
  const tooltipLeft = hovered ? Math.min(Math.max(x(hovered.t), 90), Math.max(90, width - 90)) : 0;
  const labelYs = last
    ? spreadLabels(
        series.map((item) => y((last[item.key] as number) ?? 0)),
        MARGIN.top + 4,
        MARGIN.top + innerHeight - 4,
      )
    : [];
  // Draw the first series last so it sits on top.
  const drawOrder = [...series].reverse();

  return (
    <div className="ops-chart">
      <div className="ops-legend" aria-hidden="true">
        {series.map((item) => (
          <span key={item.key} className={`ops-legend-item ${item.className}`}>
            <i />
            {item.label}
          </span>
        ))}
      </div>

      <div className="ops-chart-plot" ref={wrapRef}>
        <svg width={width} height={HEIGHT} role="img" aria-label={ariaLabel}>
          {yTicks.map((tick) => (
            <g key={tick}>
              <line className="ops-grid" x1={margin.left} x2={margin.left + innerWidth} y1={y(tick)} y2={y(tick)} />
              <text className="ops-axis-label" x={margin.left - 8} y={y(tick) + 4} textAnchor="end">
                {formatAxisValue(tick)}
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
              {areaKey ? (
                <path
                  className={`ops-area ${series.find((item) => item.key === areaKey)?.className ?? ''}`}
                  d={areaPath(areaKey, part)}
                />
              ) : null}
              {drawOrder.map((item) => (
                <path key={item.key} className={`ops-line ${item.className}`} d={linePath(item.key, part)} />
              ))}
              {/* A value with no neighbour on either side has no line, so give it a dot. */}
              {drawOrder.flatMap((item) =>
                part
                  .filter(
                    (point, index) =>
                      has(point, item.key) &&
                      !(index > 0 && has(part[index - 1], item.key)) &&
                      !(index < part.length - 1 && has(part[index + 1], item.key)),
                  )
                  .map((point) => (
                    <circle
                      key={`${item.key}-${point.t}`}
                      className={`ops-dot ${item.className}`}
                      cx={x(point.t)}
                      cy={y(point[item.key] as number)}
                      r={4}
                    />
                  )),
              )}
            </g>
          ))}

          {last && showEndLabels
            ? series.map((item, index) =>
                has(last, item.key) ? (
                  <text key={item.key} className="ops-direct-label" x={x(last.t) + 8} y={labelYs[index] + 4}>
                    {show(last, item.key)}
                    {narrow ? '' : ` ${item.unit}`}
                  </text>
                ) : null,
              )
            : null}

          {hovered ? (
            <g pointerEvents="none">
              <line
                className="ops-crosshair"
                x1={x(hovered.t)}
                x2={x(hovered.t)}
                y1={MARGIN.top}
                y2={MARGIN.top + innerHeight}
              />
              {drawOrder.filter((item) => has(hovered, item.key)).map((item) => (
                <circle
                  key={item.key}
                  className={`ops-dot ${item.className}`}
                  cx={x(hovered.t)}
                  cy={y(hovered[item.key] as number)}
                  r={4.5}
                />
              ))}
            </g>
          ) : null}

          <rect
            className="ops-hit-area"
            x={margin.left}
            y={MARGIN.top}
            width={innerWidth}
            height={innerHeight}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHoverIndex(null)}
          />
        </svg>

        {hovered ? (
          <div className="ops-tooltip" style={{ left: tooltipLeft }} role="status">
            <p className="ops-tooltip-time">{formatTime ? formatTime(hovered.t) : formatBucket(hovered.t, bucketMs)}</p>
            {series.map((item) => (
              <p key={item.key} className={`ops-tooltip-row ${item.className}`}>
                <i />
                <span>{item.label}</span>
                <strong>{show(hovered, item.key)}</strong>
              </p>
            ))}
            {bucketMs > 60_000 && aggregateNote ? <p className="ops-tooltip-note">{aggregateNote}</p> : null}
          </div>
        ) : null}

        {!points.length ? <p className="ops-chart-empty">{emptyText}</p> : null}
      </div>

      {points.length ? (
        <details className="ops-table-toggle">
          <summary>Show as table</summary>
          <div className="admin-table-wrap ops-table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Time</th>
                  {series.map((item) => (
                    <th key={item.key}>{item.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...points].reverse().map((point) => (
                  <tr key={point.t}>
                    <td>{formatTime ? formatTime(point.t) : formatBucket(point.t, bucketMs)}</td>
                    {series.map((item) => (
                      <td key={item.key}>{show(point, item.key)}</td>
                    ))}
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
