import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchAnalyticsSummary,
  fetchOpsDashboard,
  getStoredAdminToken,
  sendTestAlert,
  storeAdminToken,
  type AlertStatus,
  type AnalyticsBreakdownEntry,
  type AnalyticsSummary,
  type DashboardRange,
  type HealthCheckSummary,
  type OpsDashboard,
} from '../lib/adminAnalytics';
import { TwitchConnection } from '../components/TwitchConnection';
import { ConcurrencyChart, formatBucket } from '../components/admin/ConcurrencyChart';
import { ErrorsSection } from '../components/admin/ErrorsSection';
import { UsersSection } from '../components/admin/UsersSection';
import {
  getBrowserTwitchIdentity,
  getTwitchConnectToken,
  subscribeBrowserTwitch,
} from '../lib/twitchConnect';

const RANGES: DashboardRange[] = ['1h', '24h', '7d', '30d', '90d', '1y'];
const RANGE_LABELS: Record<DashboardRange, string> = {
  '1h': 'Last hour',
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '1y': 'Last year',
};
const RANGE_TO_DAYS: Record<DashboardRange, number> = { '1h': 1, '24h': 1, '7d': 7, '30d': 30, '90d': 90, '1y': 365 };
// Each refresh reads D1 rows (free plan: 5M a day), so long ranges refresh less often.
const DASHBOARD_REFRESH_MS = 60_000;
const LONG_RANGE_REFRESH_MS = 5 * 60_000;
function getRefreshMs(range: DashboardRange): number {
  return range === '1h' || range === '24h' ? DASHBOARD_REFRESH_MS : LONG_RANGE_REFRESH_MS;
}

function GroupHead({ title, detail }: { title: string; detail: string }) {
  return (
    <header className="ops-group-head">
      <p className="ops-group-title">{title}</p>
      <p className="ops-muted">{detail}</p>
    </header>
  );
}
const SUMMARY_REFRESH_MS = 5 * 60_000;
const CRON_STALE_MS = 3 * 60_000;

const OVERLAY_LABELS: Record<string, string> = {
  'game-score': 'Game score',
  globe: 'Globe',
  scoreboard: 'Scoreboard',
};
const OVERLAY_ORDER = ['game-score', 'globe', 'scoreboard'];

const CHECK_LABELS: Record<string, { label: string; description: string }> = {
  api: { label: 'Worker API', description: 'Round trip from this browser to the Worker' },
  database: { label: 'Database (D1)', description: 'Analytics, profiles and presence storage' },
  nhl: { label: 'NHL feed', description: 'api-web.nhle.com scores used by game score' },
  soccer: { label: 'Soccer feed', description: 'ESPN scoreboard used for soccer' },
  football: { label: 'Football feed', description: 'ESPN scoreboards used for NFL, college and UFL' },
  twitch: { label: 'Twitch', description: 'Twitch sign-in and identity service' },
};
const CHECK_ORDER = ['database', 'nhl', 'soccer', 'football', 'twitch'];

type Status = 'good' | 'warning' | 'critical' | 'unknown';

const STATUS_TEXT: Record<Status, string> = {
  good: 'Operational',
  warning: 'Degraded',
  critical: 'Down',
  unknown: 'No data',
};

function formatNumber(value: number): string {
  return new Intl.NumberFormat().format(value);
}

function formatAge(timestamp: number | null, now: number): string {
  if (!timestamp) return 'never';
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function formatUptime(uptime: number | null): string {
  if (uptime === null) return '—';
  if (uptime === 1) return '100%';
  return `${(Math.floor(uptime * 1000) / 10).toFixed(1)}%`;
}

function StatusIcon({ status }: { status: Status }) {
  // Shape + label carry the state; color only reinforces it.
  const glyph = { good: '✓', warning: '!', critical: '✕', unknown: '?' }[status];
  return (
    <span className={`ops-status-icon is-${status}`} aria-hidden="true">
      {glyph}
    </span>
  );
}

function StatusBadge({ status, label }: { status: Status; label?: string }) {
  return (
    <span className={`ops-status-badge is-${status}`}>
      <StatusIcon status={status} />
      {label ?? STATUS_TEXT[status]}
    </span>
  );
}

function checkStatus(check: HealthCheckSummary, now: number, intervalMinutes: number): Status {
  if (now - check.checkedAt > intervalMinutes * 3 * 60_000) return 'unknown';
  if (!check.ok) return 'critical';
  if (check.uptime !== null && check.uptime < 0.99) return 'warning';
  return 'good';
}

function formatBreakdownLabel(groupKey: string, rawValue: string): string {
  if (groupKey === 'playoffsOnly') return rawValue === '1' ? 'Playoffs only' : 'All games';
  if (groupKey === 'showClock') return rawValue === '1' ? 'Clock on' : 'Clock off';
  if (groupKey === 'refreshSeconds') return `${rawValue}s`;
  if (groupKey === 'teamCount') return rawValue === '0' ? 'Auto schedule' : `${rawValue} teams`;
  if (groupKey === 'teams') return rawValue === 'AUTO' ? 'Auto schedule' : rawValue;
  return rawValue;
}

function BreakdownList({
  title,
  groupKey,
  entries,
}: {
  title: string;
  groupKey: string;
  entries: AnalyticsBreakdownEntry[];
}) {
  const max = Math.max(1, ...entries.map((entry) => entry.count));
  return (
    <section className="ops-breakdown">
      <h4>{title}</h4>
      {entries.length ? (
        <ul>
          {entries.slice(0, 8).map((entry) => (
            <li key={entry.value}>
              <span className="ops-breakdown-label">{formatBreakdownLabel(groupKey, entry.value)}</span>
              <span className="ops-breakdown-bar">
                <i style={{ width: `${(entry.count / max) * 100}%` }} />
              </span>
              <span className="ops-breakdown-value">{formatNumber(entry.count)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ops-muted">No data yet.</p>
      )}
    </section>
  );
}

function HealthStrip({ recent }: { recent: HealthCheckSummary['recent'] }) {
  const cells = recent.slice(-48);
  return (
    <div className="ops-strip" role="img" aria-label={`Last ${cells.length} checks: ${cells.filter((cell) => !cell.ok).length} failed`}>
      {Array.from({ length: 48 - cells.length }, (_, index) => (
        <i key={`empty-${index}`} className="is-empty" />
      ))}
      {cells.map((cell) => (
        <i
          key={cell.t}
          className={cell.ok ? 'is-good' : 'is-critical'}
          title={`${new Date(cell.t).toLocaleString()} · ${cell.ok ? 'OK' : 'Failed'} · ${cell.latencyMs} ms`}
        />
      ))}
    </div>
  );
}

function AlertsCard({
  alerts,
  credential,
  now,
}: {
  alerts: AlertStatus | undefined;
  credential: string;
  now: number;
}) {
  const [testState, setTestState] = useState<{ sending: boolean; message: string | null; ok: boolean }>({
    sending: false,
    message: null,
    ok: true,
  });

  async function sendTest() {
    setTestState({ sending: true, message: null, ok: true });
    try {
      await sendTestAlert(credential);
      setTestState({ sending: false, message: 'Sent. Check your Discord channel.', ok: true });
    } catch (testError) {
      setTestState({
        sending: false,
        message: testError instanceof Error ? testError.message : 'Test alert failed.',
        ok: false,
      });
    }
  }

  const windowMinutes = alerts ? Math.round(alerts.windowMs / 60_000) : 10;

  return (
    <div className="ops-card">
      <div className="ops-alerts-head">
        <h3 className="ops-card-title">Discord alerts</h3>
        <StatusBadge
          status={!alerts ? 'unknown' : !alerts.configured ? 'unknown' : alerts.lastError ? 'warning' : 'good'}
          label={!alerts ? 'Unknown' : !alerts.configured ? 'Off' : alerts.lastError ? 'Not delivering' : 'On'}
        />
      </div>

      {alerts && !alerts.configured ? (
        <p className="ops-muted">
          Off. Create a webhook in your Discord channel (Edit channel → Integrations → Webhooks), then run{' '}
          <code>npx wrangler secret put DISCORD_ALERT_WEBHOOK_URL</code> in <code>worker/</code> and paste its URL.
        </p>
      ) : (
        <p className="ops-muted">
          Every {alerts?.intervalMinutes ?? 5} minutes the Worker checks the last {windowMinutes} minutes and posts
          when 5xx errors, 429s or NHL/ESPN failures spike or a health check fails twice in a row, a reminder every 2
          hours while it lasts, and a message when it clears.
        </p>
      )}

      {alerts?.lastError ? (
        <p className="ops-muted">
          <StatusIcon status="warning" /> Last alert was not delivered: {alerts.lastError}. It will be retried.
        </p>
      ) : null}

      {alerts?.active.length ? (
        <ul className="ops-alert-list">
          {alerts.active.map((alert) => (
            <li key={alert.key}>
              <StatusIcon status="warning" /> <strong>{alert.title}</strong>, started {formatAge(alert.since, now)}.{' '}
              {alert.detail}
            </li>
          ))}
        </ul>
      ) : alerts?.configured ? (
        <p className="ops-muted">
          <StatusIcon status="good" /> Nothing alerting right now.
        </p>
      ) : null}

      <div className="ops-alerts-foot">
        <button
          className="secondary-button"
          type="button"
          onClick={() => void sendTest()}
          disabled={!alerts?.configured || testState.sending}
        >
          {testState.sending ? 'Sending…' : 'Send test alert'}
        </button>
        <span className="ops-footnote" role="status">
          {testState.message ??
            (alerts?.configured
              ? `Checked ${formatAge(alerts.lastCheckAt, now)} · last message ${formatAge(alerts.lastSentAt, now)}`
              : '')}
        </span>
      </div>
    </div>
  );
}

export function AdminPage() {
  const [tokenInput, setTokenInput] = useState(() => getStoredAdminToken());
  const [activeToken, setActiveToken] = useState(() => getStoredAdminToken());
  const [twitchIdentity, setTwitchIdentity] = useState(getBrowserTwitchIdentity);
  useEffect(
    () => subscribeBrowserTwitch(() => setTwitchIdentity(getBrowserTwitchIdentity())),
    [],
  );
  // A saved read token wins; otherwise use the "Connect with Twitch" token.
  const credential = activeToken || (twitchIdentity ? getTwitchConnectToken() ?? '' : '');

  const [range, setRange] = useState<DashboardRange>('24h');
  const [dashboard, setDashboard] = useState<OpsDashboard | null>(null);
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [runningChecks, setRunningChecks] = useState(false);
  const [apiLatencyMs, setApiLatencyMs] = useState<number | null>(null);
  const [apiOk, setApiOk] = useState<boolean | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const requestId = useRef(0);

  const loadDashboard = useCallback(
    async (options: { runChecks?: boolean } = {}) => {
      if (!credential) return;
      const id = ++requestId.current;
      setLoading(true);
      const startedAt = performance.now();
      try {
        const next = await fetchOpsDashboard(credential, range, options);
        if (id !== requestId.current) return;
        setDashboard(next);
        setApiLatencyMs(Math.round(performance.now() - startedAt));
        setApiOk(true);
        setError(null);
      } catch (loadError) {
        if (id !== requestId.current) return;
        const status = (loadError as { status?: number }).status;
        setApiOk(status === 401 || status === 403 ? true : false);
        setError(loadError instanceof Error ? loadError.message : 'Unable to load the dashboard.');
        if (status === 401 || status === 403) setDashboard(null);
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [credential, range],
  );

  useEffect(() => {
    if (!credential) {
      setDashboard(null);
      setError(null);
      return;
    }
    void loadDashboard();
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadDashboard();
    }, getRefreshMs(range));
    return () => window.clearInterval(intervalId);
  }, [credential, loadDashboard, range]);

  useEffect(() => {
    if (!credential) {
      setSummary(null);
      return;
    }
    const controller = new AbortController();
    const load = () =>
      fetchAnalyticsSummary(credential, RANGE_TO_DAYS[range], controller.signal)
        .then(setSummary)
        .catch(() => undefined);
    void load();
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, SUMMARY_REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(intervalId);
    };
  }, [credential, range]);

  // Keeps the "x seconds ago" labels moving between refreshes.
  useEffect(() => {
    const intervalId = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(intervalId);
  }, []);

  async function runChecksNow() {
    setRunningChecks(true);
    await loadDashboard({ runChecks: true });
    setRunningChecks(false);
  }

  function saveToken() {
    const normalizedToken = tokenInput.trim();
    storeAdminToken(normalizedToken);
    setActiveToken(normalizedToken);
  }

  function clearToken() {
    storeAdminToken('');
    setTokenInput('');
    setActiveToken('');
  }

  // ---- Not signed in -------------------------------------------------------
  if (!credential) {
    return (
      <main className="ops-page">
        <section className="ops-signin">
          <p className="eyebrow">Stream tools · Ops</p>
          <h1>Admin dashboard</h1>
          <p className="ops-muted">
            Live overlay concurrency and service health. Connect with an admin Twitch account to open it.
          </p>
          <TwitchConnection />
          <details className="admin-token-fallback">
            <summary>Use a read token instead</summary>
            <div className="field">
              <span>Read token</span>
              <input
                className="admin-input"
                type="password"
                value={tokenInput}
                onChange={(event) => setTokenInput(event.target.value)}
                placeholder="Paste ANALYTICS_READ_TOKEN"
                autoComplete="current-password"
              />
            </div>
            <div className="admin-toolbar">
              <button className="primary-button" type="button" onClick={saveToken}>
                Save token
              </button>
            </div>
          </details>
        </section>
      </main>
    );
  }

  // ---- Derived state -------------------------------------------------------
  const intervalMinutes = dashboard?.health.intervalMinutes ?? 5;
  const checks = CHECK_ORDER.map((name) => dashboard?.health.checks.find((check) => check.name === name)).filter(
    (check): check is HealthCheckSummary => Boolean(check),
  );
  const checkStatuses = checks.map((check) => checkStatus(check, now, intervalMinutes));
  const cron = dashboard?.cron ?? null;
  const cronLastRun = cron?.lastRunAt ?? null;
  const cronStale = dashboard ? !cronLastRun || now - cronLastRun > CRON_STALE_MS : false;
  const apiStatus: Status = apiOk === null ? 'unknown' : apiOk ? 'good' : 'critical';

  const SEVERITY: Record<Status, number> = { good: 0, unknown: 1, warning: 2, critical: 3 };
  let overall: Status = 'good';
  const problems: string[] = [];
  const raise = (level: Status, problem: string) => {
    if (SEVERITY[level] > SEVERITY[overall]) overall = level;
    problems.push(problem);
  };

  if (apiStatus === 'critical') raise('critical', 'The Worker API is not responding.');
  checks.forEach((check, index) => {
    const label = CHECK_LABELS[check.name]?.label ?? check.name;
    if (checkStatuses[index] === 'critical') {
      raise(
        check.name === 'database' ? 'critical' : 'warning',
        `${label} failed its last check${check.detail ? ` (${check.detail})` : ''}.`,
      );
    } else if (checkStatuses[index] === 'warning') {
      raise('warning', `${label} had failures in this range.`);
    }
  });

  if (dashboard) {
    if (!cron) {
      raise(
        'unknown',
        "The every-minute job hasn't run yet. Cloudflare can take up to 15 minutes to start a new schedule after a deploy.",
      );
    } else if (!cron.ok) {
      raise('warning', `The every-minute job failed ${formatAge(cron.lastRunAt, now)}: ${cron.error ?? 'unknown error'}.`);
    } else if (cronStale) {
      raise('warning', `The every-minute job stopped. It last ran ${formatAge(cron.lastRunAt, now)}.`);
    }
  }

  if (dashboard?.alerts?.lastError) {
    raise('warning', `A Discord alert could not be delivered: ${dashboard.alerts.lastError}.`);
  }

  const recentErrors = dashboard?.errors?.recent;
  if (recentErrors) {
    const { worker, upstream } = recentErrors;
    const serverRate = worker.requests ? worker.server5xx / worker.requests : 0;
    if (worker.server5xx >= 3 && serverRate >= 0.05) {
      raise(
        'critical',
        `${Math.round(serverRate * 100)}% of requests failed with a server error in the last 15 minutes (${formatNumber(worker.server5xx)}).`,
      );
    } else if (worker.server5xx > 0) {
      raise('warning', `${formatNumber(worker.server5xx)} server errors (5xx) in the last 15 minutes.`);
    }
    if (worker.rateLimited > 0) {
      raise('warning', `${formatNumber(worker.rateLimited)} requests got 429 Too Many Requests in the last 15 minutes.`);
    }
    const refused = upstream.rateLimited + upstream.server5xx + upstream.network;
    if (refused > 0) {
      raise(
        'warning',
        `The NHL or ESPN API refused ${formatNumber(refused)} calls in the last 15 minutes${worker.stale ? `; overlays got cached scores ${formatNumber(worker.stale)} times` : ''}.`,
      );
    }
    if (recentErrors.overlayIssues > 0) {
      const affected = dashboard?.errors?.overlaysWithIssues.length ?? 0;
      raise(
        'warning',
        `Overlays reported ${formatNumber(recentErrors.overlayIssues)} errors in the last 15 minutes${affected ? ` (${affected} live ${affected === 1 ? 'overlay' : 'overlays'} affected)` : ''}.`,
      );
    }
  }

  if (dashboard && !checks.length && overall === 'good') overall = 'unknown';

  const overallText =
    overall === 'good'
      ? 'All systems operational'
      : overall === 'unknown'
        ? 'Waiting for the first scheduled checks'
        : overall === 'critical'
          ? 'Service disruption'
          : 'Degraded performance';

  const live = dashboard?.live;
  const concurrency = dashboard?.concurrency;
  const byOverlay = OVERLAY_ORDER.map((overlay) => ({
    overlay,
    now: live?.byOverlay.find((row) => row.overlay === overlay)?.overlays ?? 0,
    streamers: live?.byOverlay.find((row) => row.overlay === overlay)?.owners ?? 0,
    peak: concurrency?.byOverlay.find((row) => row.overlay === overlay)?.peakOverlays ?? 0,
  }));
  const overlayMax = Math.max(1, ...byOverlay.map((row) => Math.max(row.now, row.peak)));

  return (
    <main className="ops-page">
      {/* ---- Header ---- */}
      <header className="ops-header">
        <div>
          <p className="eyebrow">Stream tools · Ops</p>
          <h1>Admin dashboard</h1>
        </div>
        <div className="ops-header-meta">
          <span className="ops-muted">
            {activeToken ? 'Signed in with read token' : `Signed in as ${twitchIdentity?.login ?? 'unknown'}`}
          </span>
          <span className="ops-refresh">
            <span className={`ops-pulse${loading ? ' is-loading' : ''}`} aria-hidden="true" />
            {dashboard ? `Updated ${formatAge(dashboard.generatedAt, now)}` : loading ? 'Loading…' : 'Not loaded'}
            <span className="ops-muted"> · auto-refresh {getRefreshMs(range) / 60_000} min</span>
          </span>
          {activeToken ? (
            <button className="ops-link-button" type="button" onClick={clearToken}>
              Forget token
            </button>
          ) : null}
        </div>
      </header>

      {/* ---- Overall status banner ---- */}
      <section className={`ops-banner is-${overall}`} aria-live="polite">
        <StatusIcon status={overall} />
        <div>
          <p className="ops-banner-title">{overallText}</p>
          {problems.length ? (
            <ul className="ops-banner-problems">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          ) : (
            <p className="ops-muted">
              {dashboard
                ? `Every check passed. Health is probed every ${intervalMinutes} minutes.`
                : 'Loading the latest status…'}
            </p>
          )}
        </div>
        <button className="secondary-button ops-banner-action" type="button" onClick={() => void runChecksNow()} disabled={runningChecks}>
          {runningChecks ? 'Checking…' : 'Run checks now'}
        </button>
      </section>

      {error ? (
        <p className="ops-error" role="alert">
          <StatusIcon status="critical" /> {error}
        </p>
      ) : null}

      {/* ---- Range (applies to every section) + jump links ---- */}
      <div className="ops-toolbar">
        <nav className="ops-group-nav" aria-label="Dashboard sections">
          <a href="#live-telemetry">Live telemetry</a>
          <a href="#errors">Errors</a>
          <a href="#debug">Debug</a>
        </nav>
        <div className="ops-range" role="group" aria-label="Time range">
          {RANGES.map((option) => (
            <button
              key={option}
              type="button"
              className={option === range ? 'is-active' : ''}
              aria-pressed={option === range}
              onClick={() => setRange(option)}
            >
              {option}
            </button>
          ))}
        </div>
      </div>

      {/* ================= Live telemetry ================= */}
      <div className="ops-group" id="live-telemetry">
      <GroupHead title="Live telemetry" detail="Who is live, how many at once, and how the overlays are used." />

      <section className="ops-section">
        <div className="ops-section-head">
          <div>
            <h2>Concurrent users</h2>
            <p className="ops-muted">
              Overlays open in OBS. Each one sends a heartbeat every minute; a streamer can run several.
              {range === '90d' || range === '1y' ? ' Over 90 days and a year, each point is one day’s peak.' : ''}
            </p>
          </div>
        </div>

        <div className="ops-kpis">
          <article className="ops-kpi is-hero">
            <p className="ops-kpi-label">
              <span className="ops-live-dot" aria-hidden="true" /> Live overlays now
            </p>
            <p className="ops-kpi-value">{live ? formatNumber(live.overlays) : '—'}</p>
            <p className="ops-kpi-sub">{live ? `${formatNumber(live.owners)} streamers` : ' '}</p>
          </article>
          <article className="ops-kpi">
            <p className="ops-kpi-label">Peak · {RANGE_LABELS[range].toLowerCase()}</p>
            <p className="ops-kpi-value">{concurrency?.peak ? formatNumber(concurrency.peak.overlays) : '—'}</p>
            <p className="ops-kpi-sub">
              {concurrency?.peak && concurrency.peak.overlays > 0
                ? formatBucket(concurrency.peak.at, Math.max(dashboard?.bucketMs ?? 0, 3_600_000))
                : 'No overlays yet'}
            </p>
          </article>
          <article className="ops-kpi">
            <p className="ops-kpi-label">Peak streamers</p>
            <p className="ops-kpi-value">{concurrency ? formatNumber(concurrency.peakOwners) : '—'}</p>
            <p className="ops-kpi-sub">{RANGE_LABELS[range]}</p>
          </article>
          <article className="ops-kpi">
            <p className="ops-kpi-label">Average overlays</p>
            <p className="ops-kpi-value">{concurrency ? concurrency.averageOverlays : '—'}</p>
            <p className="ops-kpi-sub">
              {concurrency ? `${formatNumber(concurrency.samples)} ${range === '90d' || range === '1y' ? 'samples, day-weighted' : 'minute samples'}` : ' '}
            </p>
          </article>
          <article className="ops-kpi">
            <p className="ops-kpi-label">Last heartbeat</p>
            <p className="ops-kpi-value is-small">{dashboard ? formatAge(dashboard.lastHeartbeatAt, now) : '—'}</p>
            <p className="ops-kpi-sub">From any overlay</p>
          </article>
        </div>

        <div className="ops-card">
          <h3 className="ops-card-title">Concurrency · {RANGE_LABELS[range].toLowerCase()}</h3>
          {dashboard ? (
            <ConcurrencyChart
              points={dashboard.concurrency.series}
              bucketMs={dashboard.bucketMs}
              range={dashboard.range}
              rangeMs={dashboard.rangeMs}
              endAt={dashboard.generatedAt}
            />
          ) : (
            <div className="ops-skeleton" />
          )}
        </div>

        <UsersSection credential={credential} days={RANGE_TO_DAYS[range]} now={now} formatAge={formatAge} />

        <div className="ops-grid-2">
          <div className="ops-card">
            <h3 className="ops-card-title">By overlay</h3>
            <table className="ops-overlay-table">
              <thead>
                <tr>
                  <th>Overlay</th>
                  <th>Now</th>
                  <th className="ops-col-bar">
                    <span className="sr-only">Now compared with peak</span>
                  </th>
                  <th>Peak</th>
                </tr>
              </thead>
              <tbody>
                {byOverlay.map((row) => (
                  <tr key={row.overlay}>
                    <td>{OVERLAY_LABELS[row.overlay]}</td>
                    <td className="ops-num">
                      {row.now}
                      <span className="ops-muted"> · {row.streamers} str.</span>
                    </td>
                    <td className="ops-col-bar">
                      <span className="ops-bar-track" title={`Now ${row.now}, peak ${row.peak}`}>
                        <i className="is-peak" style={{ width: `${(row.peak / overlayMax) * 100}%` }} />
                        <i className="is-now" style={{ width: `${(row.now / overlayMax) * 100}%` }} />
                      </span>
                    </td>
                    <td className="ops-num">{row.peak}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="ops-footnote">
              <span className="ops-key is-now" /> now <span className="ops-key is-peak" /> peak in range
            </p>
          </div>

          <div className="ops-card">
            <h3 className="ops-card-title">
              Live channels <span className="ops-muted">· globe overlays</span>
            </h3>
            {live?.channels.length ? (
              <div className="admin-table-wrap ops-table-scroll is-short">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Channel</th>
                      <th>Overlay</th>
                      <th>Live for</th>
                    </tr>
                  </thead>
                  <tbody>
                    {live.channels.map((entry) => (
                      <tr key={`${entry.channel}|${entry.overlay}`}>
                        <td>
                          <a href={`https://www.twitch.tv/${entry.channel}`} target="_blank" rel="noreferrer">
                            {entry.channel}
                          </a>
                        </td>
                        <td>{OVERLAY_LABELS[entry.overlay] ?? entry.overlay}</td>
                        <td>{formatAge(entry.since, now).replace(' ago', '')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="ops-muted">
                No globe overlays are live. Game score overlays don&apos;t report a channel name.
              </p>
            )}
          </div>
        </div>
      </section>

      {/* ---- Usage ---- */}
      <section className="ops-section">
        <div className="ops-section-head">
          <div>
            <h2>Usage</h2>
            <p className="ops-muted">
              From overlay and settings page events over the last {RANGE_TO_DAYS[range]}{' '}
              {RANGE_TO_DAYS[range] === 1 ? 'day' : 'days'}. Refreshes every 5 minutes.
            </p>
          </div>
        </div>

        <div className="ops-kpis is-compact">
          {[
            ['Unique installs', summary?.totals.uniqueUsers],
            ['Overlay installs', summary?.totals.overlayUsers],
            ['Overlay loads', summary?.totals.overlayLoads],
            ['Settings views', summary?.totals.settingsViews],
            ['Link copies', summary?.totals.overlayLinkCopies],
          ].map(([label, value]) => (
            <article key={label as string} className="ops-kpi">
              <p className="ops-kpi-label">{label}</p>
              <p className="ops-kpi-value is-small">{typeof value === 'number' ? formatNumber(value) : '—'}</p>
            </article>
          ))}
        </div>

        {summary ? (
          <>
            <details className="ops-card ops-details">
              <summary>Daily activity</summary>
              {summary.daily.length ? (
                <div className="admin-table-wrap ops-table-scroll">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Day</th>
                        <th>Unique installs</th>
                        <th>Overlay loads</th>
                        <th>Link copies</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.daily.map((entry) => (
                        <tr key={entry.day}>
                          <td>{entry.day}</td>
                          <td>{formatNumber(entry.uniqueUsers)}</td>
                          <td>{formatNumber(entry.overlayLoads)}</td>
                          <td>{formatNumber(entry.overlayLinkCopies)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="ops-muted">No events in this window.</p>
              )}
            </details>

          </>
        ) : null}
      </section>
      </div>

      {/* ================= Errors ================= */}
      <div className="ops-group" id="errors">
      <GroupHead title="Errors" detail="Service health, failed requests and the Discord alerts they trigger." />

      {/* ---- Health ---- */}
      <section className="ops-section">
        <div className="ops-section-head">
          <div>
            <h2>Service health</h2>
            <p className="ops-muted">
              Probed by the Worker every {intervalMinutes} minutes. Uptime covers{' '}
              {RANGE_LABELS[range].toLowerCase()}
              {dashboard && dashboard.health.windowMs < dashboard.rangeMs ? ' (checks are kept for 14 days)' : ''}.
            </p>
          </div>
        </div>

        <div className="ops-health-grid">
          <article className="ops-card ops-health">
            <div className="ops-health-head">
              <h3>{CHECK_LABELS.api.label}</h3>
              <StatusBadge status={apiStatus} />
            </div>
            <p className="ops-muted ops-health-desc">{CHECK_LABELS.api.description}</p>
            <dl className="ops-health-stats">
              <div>
                <dt>Latency</dt>
                <dd>{apiLatencyMs === null ? '—' : `${apiLatencyMs} ms`}</dd>
              </div>
              <div>
                <dt>Cron</dt>
                <dd className={cronStale ? 'is-warning' : ''}>
                  {dashboard ? (cron && !cron.ok ? 'Failing' : formatAge(cronLastRun, now)) : '—'}
                </dd>
              </div>
            </dl>
          </article>

          {CHECK_ORDER.map((name) => {
            const check = checks.find((candidate) => candidate.name === name);
            const status = check ? checkStatus(check, now, intervalMinutes) : 'unknown';
            return (
              <article key={name} className="ops-card ops-health">
                <div className="ops-health-head">
                  <h3>{CHECK_LABELS[name].label}</h3>
                  <StatusBadge status={status} />
                </div>
                <p className="ops-muted ops-health-desc">{CHECK_LABELS[name].description}</p>
                <dl className="ops-health-stats">
                  <div>
                    <dt>Uptime</dt>
                    <dd>{check ? formatUptime(check.uptime) : '—'}</dd>
                  </div>
                  <div>
                    <dt>Latency</dt>
                    <dd>{check ? `${check.latencyMs} ms` : '—'}</dd>
                  </div>
                  <div>
                    <dt>Avg</dt>
                    <dd>{check ? `${check.avgLatencyMs} ms` : '—'}</dd>
                  </div>
                </dl>
                {check ? <HealthStrip recent={check.recent} /> : <div className="ops-strip is-placeholder" />}
                <p className="ops-footnote">
                  {check
                    ? `Checked ${formatAge(check.checkedAt, now)}${check.detail ? ` · ${check.detail}` : ''}`
                    : 'Not checked yet'}
                </p>
              </article>
            );
          })}
        </div>

        <div className="ops-card">
          <h3 className="ops-card-title">Recent incidents</h3>
          {dashboard?.health.incidents.length ? (
            <div className="admin-table-wrap ops-table-scroll is-short">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Service</th>
                    <th>Problem</th>
                    <th>Latency</th>
                  </tr>
                </thead>
                <tbody>
                  {dashboard.health.incidents.map((incident) => (
                    <tr key={`${incident.name}-${incident.at}`}>
                      <td>{new Date(incident.at).toLocaleString()}</td>
                      <td>{CHECK_LABELS[incident.name]?.label ?? incident.name}</td>
                      <td>{incident.detail ?? (incident.statusCode ? `HTTP ${incident.statusCode}` : 'Failed')}</td>
                      <td>{incident.latencyMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ops-muted">
              <StatusIcon status="good" /> No failed checks {RANGE_LABELS[range].toLowerCase()}.
            </p>
          )}
        </div>

        <AlertsCard alerts={dashboard?.alerts} credential={credential} now={now} />
      </section>

      <ErrorsSection
        errors={dashboard?.errors}
        range={range}
        rangeLabel={RANGE_LABELS[range]}
        bucketMs={dashboard?.errors?.bucketMs ?? dashboard?.bucketMs ?? 60_000}
        rangeMs={dashboard?.rangeMs ?? 3_600_000}
        endAt={dashboard?.generatedAt ?? now}
        now={now}
        formatAge={formatAge}
      />

      </div>

      {/* ================= Debug ================= */}
      <div className="ops-group" id="debug">
      <GroupHead title="Debug" detail="Where installs come from and which settings they run, across everyone." />

      <section className="ops-section">
        {summary ? (
          <>
            <details className="ops-card ops-details">
              <summary>Audience</summary>
              <div className="ops-breakdown-grid">
                <BreakdownList title="Countries" groupKey="countries" entries={summary.audience.countries} />
                <BreakdownList title="Regions" groupKey="regions" entries={summary.audience.regions} />
                <BreakdownList title="Cities" groupKey="cities" entries={summary.audience.cities} />
                <BreakdownList title="Timezones" groupKey="timezones" entries={summary.audience.timezones} />
                <BreakdownList title="Browsers" groupKey="browsers" entries={summary.audience.browsers} />
                <BreakdownList title="Platforms" groupKey="platforms" entries={summary.audience.platforms} />
                <BreakdownList title="Networks" groupKey="networks" entries={summary.audience.networks} />
              </div>
            </details>

            <details className="ops-card ops-details">
              <summary>Overlay settings</summary>
              <div className="ops-breakdown-grid">
                <BreakdownList title="Style" groupKey="style" entries={summary.settings.style} />
                <BreakdownList title="Layout" groupKey="layout" entries={summary.settings.layout} />
                <BreakdownList title="Mode" groupKey="mode" entries={summary.settings.mode} />
                <BreakdownList title="Clock" groupKey="showClock" entries={summary.settings.showClock} />
                <BreakdownList title="Team count" groupKey="teamCount" entries={summary.settings.teamCount} />
                <BreakdownList title="Teams" groupKey="teams" entries={summary.settings.teams} />
                <BreakdownList title="Entry path" groupKey="paths" entries={summary.settings.paths} />
              </div>
            </details>
          </>
        ) : null}
      </section>
      </div>

      <footer className="ops-footer">
        <span>
          App v{__APP_VERSION__}
          {__APP_BUILD_NUMBER__ ? ` · build ${__APP_BUILD_NUMBER__}` : ''}
        </span>
        <span>Privacy: country, city, browser and network are stored per install, for reporting and debugging. Raw IPs are not.</span>
      </footer>
    </main>
  );
}
