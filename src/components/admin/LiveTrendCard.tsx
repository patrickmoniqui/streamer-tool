import { useEffect, useState } from 'react';
import { fetchLiveTrend, type LiveTrend } from '../../lib/adminAnalytics';
import { TimeSeriesChart, type ChartSeries, type TimePoint } from './TimeSeriesChart';

const DAY_MS = 86_400_000;
const TREND_RANGES = [30, 90, 365] as const;
const TREND_REFRESH_MS = 5 * 60_000;

const SERIES: readonly ChartSeries[] = [
  { key: 'uniqueOwners', label: 'Streamers live that day', unit: 'that day', className: 'is-series-1' },
  { key: 'peakOwners', label: 'Peak live at once', unit: 'peak', className: 'is-series-2' },
  { key: 'avgOwners', label: 'Average live at once', unit: 'avg', className: 'is-series-3' },
];

function formatDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  // Noon UTC keeps the calendar day the same in every viewer timezone.
  return new Date(Date.UTC(year, month - 1, date, 12)).toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function Change({ current, previous }: { current: number; previous: number | null }) {
  if (previous === null) return <p className="ops-kpi-sub">No earlier week yet</p>;
  const diff = current - previous;
  if (diff === 0) return <p className="ops-kpi-sub">Same as prior week</p>;
  const percent = previous > 0 ? ` (${diff > 0 ? '+' : ''}${Math.round((diff / previous) * 100)}%)` : '';
  return (
    <p className="ops-kpi-sub">
      {diff > 0 ? '▲' : '▼'} {Math.abs(diff)} vs prior week{percent}
    </p>
  );
}

/** Day-by-day live streamers, kept long after the minute samples are pruned. */
export function LiveTrendCard({ credential }: { credential: string }) {
  const [days, setDays] = useState<(typeof TREND_RANGES)[number]>(90);
  const [trend, setTrend] = useState<LiveTrend | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!credential) return;
    const controller = new AbortController();
    const load = () =>
      fetchLiveTrend(credential, days, controller.signal)
        .then((result) => {
          setTrend(result);
          setError(null);
        })
        .catch((loadError: unknown) => {
          if (!controller.signal.aborted) {
            setError(loadError instanceof Error ? loadError.message : 'Unable to load the trend.');
          }
        });
    void load();
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, TREND_REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(intervalId);
    };
  }, [credential, days]);

  const byTime = new Map(trend?.points.map((point) => [point.t, point.day]) ?? []);
  const points = (trend?.points ?? []).map(
    (point): TimePoint => ({
      t: point.t,
      uniqueOwners: point.uniqueOwners,
      peakOwners: point.peakOwners,
      avgOwners: point.avgOwners,
    }),
  );
  const endAt = trend ? trend.todayStart + DAY_MS : Date.now();
  const latest = trend?.points[trend.points.length - 1];

  return (
    <div className="ops-card">
      <div className="ops-trend-head">
        <h3 className="ops-card-title">Live streamers · daily trend</h3>
        <div className="ops-range" role="group" aria-label="Trend range">
          {TREND_RANGES.map((option) => (
            <button
              key={option}
              type="button"
              className={option === days ? 'is-active' : ''}
              aria-pressed={option === days}
              onClick={() => setDays(option)}
            >
              {option}d
            </button>
          ))}
        </div>
      </div>

      {error ? <p className="ops-muted" role="alert">{error}</p> : null}

      {trend ? (
        <>
          <div className="ops-kpis is-compact">
            <article className="ops-kpi">
              <p className="ops-kpi-label">Streamers, last 7 days</p>
              <p className="ops-kpi-value is-small">{trend.week.uniqueOwners.toLocaleString()}</p>
              <Change current={trend.week.uniqueOwners} previous={trend.week.previousUniqueOwners} />
            </article>
            <article className="ops-kpi">
              <p className="ops-kpi-label">Peak at once, 7 days</p>
              <p className="ops-kpi-value is-small">{trend.week.peakOwners.toLocaleString()}</p>
              <Change current={trend.week.peakOwners} previous={trend.week.previousPeakOwners} />
            </article>
            <article className="ops-kpi">
              <p className="ops-kpi-label">Today so far</p>
              <p className="ops-kpi-value is-small">
                {latest?.day === trend.today ? (latest.uniqueOwners ?? 0).toLocaleString() : '0'}
              </p>
              <p className="ops-kpi-sub">
                peak {latest?.day === trend.today ? latest.peakOwners : 0} at once
              </p>
            </article>
          </div>

          <TimeSeriesChart
            points={points}
            series={SERIES}
            bucketMs={DAY_MS}
            range="30d"
            rangeMs={days * DAY_MS}
            endAt={endAt}
            ariaLabel={`Live streamers per day over the last ${days} days.`}
            emptyText="No days recorded yet. A day appears once the Worker has taken samples for it."
            formatTime={(t) => {
              const day = byTime.get(t);
              return day ? formatDay(day) : new Date(t).toLocaleDateString();
            }}
          />

          <p className="ops-footnote">
            Days run midnight to midnight, {trend.timezone.replace('_', ' ')} time. &ldquo;Streamers live that
            day&rdquo; counts each streamer once however long they were live
            {trend.firstUniqueDay ? `; it is tracked from ${formatDay(trend.firstUniqueDay)} on` : ''}. Peak and
            average come from the one-minute samples.
          </p>
        </>
      ) : !error ? (
        <div className="ops-skeleton" />
      ) : null}
    </div>
  );
}
