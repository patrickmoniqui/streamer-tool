import type { DashboardRange, ErrorSummary, OutcomeCounts } from '../../lib/adminAnalytics';
import { TimeSeriesChart, type ChartSeries, type TimePoint } from './TimeSeriesChart';

const ERROR_SERIES: readonly ChartSeries[] = [
  { key: 'server5xx', label: 'Server errors (5xx)', unit: '5xx', className: 'is-series-1' },
  { key: 'rateLimited', label: 'Too many requests (429)', unit: '429', className: 'is-series-2' },
  { key: 'client4xx', label: 'Client errors (4xx)', unit: '4xx', className: 'is-series-3' },
  { key: 'overlayIssues', label: 'Overlay errors', unit: 'overlay', className: 'is-series-4' },
];

const ROUTE_LABELS: Record<string, string> = {
  nhl: 'NHL scores',
  soccer: 'Soccer scores',
  football: 'Football scores',
  'globe-profile': 'Globe settings',
  globe: 'Globe check-ins',
  heartbeat: 'Overlay heartbeats',
  events: 'Analytics events',
  admin: 'Admin dashboard',
  profiles: 'Game score profiles',
  twitch: 'Twitch API',
  dancefloor: 'Dancefloor',
  auth: 'Twitch sign-in',
  other: 'Other',
};

const UPSTREAM_LABELS: Record<string, string> = {
  nhl: 'NHL API (api-web.nhle.com)',
  soccer: 'ESPN soccer',
  football: 'ESPN football',
};

const OVERLAY_LABELS: Record<string, string> = {
  'game-score': 'Game score',
  globe: 'Globe',
  scoreboard: 'Scoreboard',
};

const ISSUE_TARGETS: Record<string, string> = {
  score: 'Scores',
  schedule: 'Schedule',
  'soccer-score': 'Soccer scores',
  'soccer-schedule': 'Soccer schedule',
  football: 'Football scores',
  'globe-profile': 'Globe settings',
  'globe-checkins': 'Globe check-ins',
  globe: 'Globe API',
  profile: 'Game score profile',
  twitch: 'Twitch API',
  api: 'API',
};

const STATUS_NAMES: Record<string, string> = {
  '400': 'bad request',
  '401': 'unauthorized',
  '403': 'forbidden',
  '429': 'too many requests',
  '500': 'server error',
  '502': 'bad gateway',
  '503': 'unavailable',
  '504': 'timeout',
  network: 'network failure',
  stale: 'got cached data',
};

/** "score:429" → "Scores · 429 too many requests". */
export function describeIssue(kind: string | null): string {
  if (!kind) return 'Unknown';
  if (kind === 'chat-reconnect') return 'Twitch chat dropped and reconnected';
  if (kind === 'script-error') return 'Script error';
  if (kind === 'unhandled-rejection') return 'Unhandled error';
  const [target, status] = kind.split(':');
  if (!status) return kind;
  const name = STATUS_NAMES[status];
  const code = /^\d+$/.test(status) ? `${status}${name ? ` ${name}` : ''}` : name ?? status;
  return `${ISSUE_TARGETS[target] ?? target} · ${code}`;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat().format(value);
}

function formatRate(part: number, total: number): string {
  if (!total) return '—';
  const rate = (part / total) * 100;
  if (rate === 0) return '0%';
  if (rate < 0.1) return '<0.1%';
  return `${rate < 10 ? rate.toFixed(1) : Math.round(rate)}%`;
}

function errorCount(counts: OutcomeCounts): number {
  return counts.server5xx + counts.rateLimited + counts.client4xx;
}

export function ErrorsSection({
  errors,
  range,
  rangeLabel,
  bucketMs,
  rangeMs,
  endAt,
  now,
  formatAge,
}: {
  errors: ErrorSummary | undefined;
  range: DashboardRange;
  rangeLabel: string;
  bucketMs: number;
  rangeMs: number;
  endAt: number;
  now: number;
  formatAge: (timestamp: number | null, now: number) => string;
}) {
  const totals = errors?.totals;
  const overlayIssueTotal = errors?.issueKinds.reduce((sum, entry) => sum + entry.count, 0) ?? 0;
  const tiles: Array<{ label: string; value: string; sub: string; alert: boolean }> = [
    {
      label: 'Requests',
      value: totals ? formatNumber(totals.requests) : '—',
      sub: totals ? `${formatRate(totals.ok, totals.requests)} successful` : ' ',
      alert: false,
    },
    {
      label: 'Server errors · 5xx',
      value: totals ? formatNumber(totals.server5xx) : '—',
      sub: totals ? `${formatRate(totals.server5xx, totals.requests)} of requests` : ' ',
      alert: Boolean(totals?.server5xx),
    },
    {
      label: 'Too many requests · 429',
      value: totals ? formatNumber(totals.rateLimited) : '—',
      sub: 'Sent to users',
      alert: Boolean(totals?.rateLimited),
    },
    {
      label: 'Client errors · 4xx',
      value: totals ? formatNumber(totals.client4xx) : '—',
      sub: 'Bad request or not allowed',
      alert: false,
    },
    {
      label: 'Served cached scores',
      value: totals ? formatNumber(totals.stale) : '—',
      sub: 'NHL refused the call',
      alert: Boolean(totals?.stale),
    },
    {
      label: 'Overlay errors',
      value: errors ? formatNumber(overlayIssueTotal) : '—',
      sub: 'Reported from OBS',
      alert: overlayIssueTotal > 0,
    },
  ];

  return (
    <section className="ops-section">
      <div className="ops-section-head">
        <div>
          <h2>Errors &amp; failures</h2>
          <p className="ops-muted">
            What users actually hit: every Worker response, refusals from the NHL and ESPN APIs, and errors that
            overlays report from OBS with their heartbeat. Counts land within about a minute.
          </p>
        </div>
      </div>

      <div className="ops-kpis is-compact is-six">
        {tiles.map((tile) => (
          <article key={tile.label} className={`ops-kpi${tile.alert ? ' is-alert' : ''}`}>
            <p className="ops-kpi-label">{tile.label}</p>
            <p className="ops-kpi-value is-small">{tile.value}</p>
            <p className="ops-kpi-sub">{tile.sub}</p>
          </article>
        ))}
      </div>

      <div className="ops-card">
        <h3 className="ops-card-title">Errors over time · {rangeLabel.toLowerCase()}</h3>
        {errors ? (
          <TimeSeriesChart
            points={errors.series as unknown as TimePoint[]}
            series={ERROR_SERIES}
            bucketMs={bucketMs}
            range={range}
            rangeMs={rangeMs}
            endAt={endAt}
            ariaLabel={`Errors over the last ${range}: ${totals?.server5xx ?? 0} server errors, ${totals?.rateLimited ?? 0} rate limited, ${totals?.client4xx ?? 0} client errors, ${overlayIssueTotal} overlay errors.`}
            emptyText="No requests recorded in this range yet. Counting starts with this deploy."
            aggregateNote="Total in this interval"
          />
        ) : (
          <div className="ops-skeleton" />
        )}
      </div>

      <div className="ops-grid-2">
        <div className="ops-card">
          <h3 className="ops-card-title">By route</h3>
          {errors?.routes.length ? (
            <div className="admin-table-wrap ops-table-scroll is-short">
              <table className="admin-table ops-num-table">
                <thead>
                  <tr>
                    <th>Route</th>
                    <th>Requests</th>
                    <th>5xx</th>
                    <th>429</th>
                    <th>4xx</th>
                    <th>Error rate</th>
                  </tr>
                </thead>
                <tbody>
                  {errors.routes.map((row) => (
                    <tr key={row.route}>
                      <td>{ROUTE_LABELS[row.route] ?? row.route}</td>
                      <td>{formatNumber(row.requests)}</td>
                      <td className={row.server5xx ? 'is-bad' : ''}>{formatNumber(row.server5xx)}</td>
                      <td className={row.rateLimited ? 'is-bad' : ''}>{formatNumber(row.rateLimited)}</td>
                      <td>{formatNumber(row.client4xx)}</td>
                      <td>{formatRate(errorCount(row), row.requests)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ops-muted">No requests recorded yet.</p>
          )}
        </div>

        <div className="ops-card">
          <h3 className="ops-card-title">Upstream APIs</h3>
          {errors?.upstream.length ? (
            <div className="admin-table-wrap ops-table-scroll is-short">
              <table className="admin-table ops-num-table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Calls</th>
                    <th>429</th>
                    <th>5xx</th>
                    <th>Unreachable</th>
                    <th>Failure rate</th>
                  </tr>
                </thead>
                <tbody>
                  {errors.upstream.map((row) => {
                    const failed = row.rateLimited + row.server5xx + row.network + row.client4xx;
                    return (
                      <tr key={row.source}>
                        <td>{UPSTREAM_LABELS[row.source] ?? row.source}</td>
                        <td>{formatNumber(row.requests)}</td>
                        <td className={row.rateLimited ? 'is-bad' : ''}>{formatNumber(row.rateLimited)}</td>
                        <td className={row.server5xx ? 'is-bad' : ''}>{formatNumber(row.server5xx)}</td>
                        <td className={row.network ? 'is-bad' : ''}>{formatNumber(row.network)}</td>
                        <td>{formatRate(failed, row.requests)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ops-muted">No upstream calls yet. Cached responses don&apos;t reach the APIs.</p>
          )}
          <p className="ops-footnote">
            Only cache misses reach these APIs. When the NHL API refuses, overlays get the last good scores instead
            of an error.
          </p>
        </div>
      </div>

      <div className="ops-grid-2">
        <div className="ops-card">
          <h3 className="ops-card-title">
            Overlays with errors <span className="ops-muted">· live, last 15 min</span>
          </h3>
          {errors?.overlaysWithIssues.length ? (
            <div className="admin-table-wrap ops-table-scroll is-short">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Streamer</th>
                    <th>Overlay</th>
                    <th>Last error</th>
                    <th>When</th>
                    <th>Count</th>
                  </tr>
                </thead>
                <tbody>
                  {errors.overlaysWithIssues.map((row, index) => (
                    <tr key={`${row.channel ?? row.owner}-${row.overlay}-${index}`}>
                      <td>
                        {row.channel ? (
                          <a href={`https://www.twitch.tv/${row.channel}`} target="_blank" rel="noreferrer">
                            {row.channel}
                          </a>
                        ) : (
                          <span className="ops-muted">Unnamed {row.owner}</span>
                        )}
                      </td>
                      <td>{OVERLAY_LABELS[row.overlay] ?? row.overlay}</td>
                      <td>{describeIssue(row.issue)}</td>
                      <td>{formatAge(row.at, now)}</td>
                      <td>{formatNumber(row.count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ops-muted">No live overlay has reported an error in the last 15 minutes.</p>
          )}
        </div>

        <div className="ops-card">
          <h3 className="ops-card-title">
            Overlay error types <span className="ops-muted">· {rangeLabel.toLowerCase()}</span>
          </h3>
          {errors?.issueKinds.length ? (
            <div className="admin-table-wrap ops-table-scroll is-short">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Error</th>
                    <th>Overlay</th>
                    <th>Count</th>
                  </tr>
                </thead>
                <tbody>
                  {errors.issueKinds.map((row) => (
                    <tr key={`${row.kind}-${row.overlay}`}>
                      <td>{describeIssue(row.kind)}</td>
                      <td>{OVERLAY_LABELS[row.overlay] ?? row.overlay}</td>
                      <td>{formatNumber(row.count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ops-muted">Overlays haven&apos;t reported any errors in this range.</p>
          )}
          <p className="ops-footnote">
            Failed API calls, chat reconnects and script errors inside the browser source. Overlays opened before this
            update start reporting after OBS reloads them.
          </p>
        </div>
      </div>
    </section>
  );
}
