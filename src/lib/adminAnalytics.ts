import { getApiBaseUrl } from './config';

const ADMIN_TOKEN_STORAGE_KEY = 'sport-live-feed-admin-token';

export interface AnalyticsBreakdownEntry {
  count: number;
  value: string;
}

export interface AnalyticsTotals {
  overlayLinkCopies: number;
  overlayLoads: number;
  overlayUsers: number;
  settingsUsers: number;
  settingsViews: number;
  uniqueUsers: number;
}

export interface AnalyticsDailyEntry {
  day: string;
  overlayLinkCopies: number;
  overlayLoads: number;
  uniqueUsers: number;
}

export interface AnalyticsSettingsSummary {
  layout: AnalyticsBreakdownEntry[];
  mode: AnalyticsBreakdownEntry[];
  paths: AnalyticsBreakdownEntry[];
  playoffsOnly: AnalyticsBreakdownEntry[];
  refreshSeconds: AnalyticsBreakdownEntry[];
  showClock: AnalyticsBreakdownEntry[];
  style: AnalyticsBreakdownEntry[];
  teamCount: AnalyticsBreakdownEntry[];
  teams: AnalyticsBreakdownEntry[];
}

export interface AnalyticsAudienceSummary {
  browsers: AnalyticsBreakdownEntry[];
  cities: AnalyticsBreakdownEntry[];
  countries: AnalyticsBreakdownEntry[];
  networks: AnalyticsBreakdownEntry[];
  platforms: AnalyticsBreakdownEntry[];
  regions: AnalyticsBreakdownEntry[];
  timezones: AnalyticsBreakdownEntry[];
}

export interface LiveOverlaySummary {
  overlays: number;
  owners: number;
  byOverlay: Array<{ overlay: string; overlays: number; owners: number }>;
  channels: Array<{ channel: string; overlay: string; since: number }>;
  windowSeconds: number;
}

export interface AnalyticsSummary {
  audience: AnalyticsAudienceSummary;
  enabled: boolean;
  live?: LiveOverlaySummary | null;
  windowDays: number;
  totals: AnalyticsTotals;
  daily: AnalyticsDailyEntry[];
  settings: AnalyticsSettingsSummary;
}

function getStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getStoredAdminToken(): string {
  return getStorage()?.getItem(ADMIN_TOKEN_STORAGE_KEY)?.trim() ?? '';
}

export function storeAdminToken(token: string): void {
  const storage = getStorage();

  if (!storage) {
    return;
  }

  const normalizedToken = token.trim();

  if (!normalizedToken) {
    storage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    return;
  }

  storage.setItem(ADMIN_TOKEN_STORAGE_KEY, normalizedToken);
}

export type DashboardRange = '1h' | '24h' | '7d' | '30d' | '90d' | '1y';

export interface ConcurrencyPoint {
  t: number;
  overlays: number;
  owners: number;
}

export interface HealthCheckSummary {
  name: string;
  ok: boolean;
  checkedAt: number;
  latencyMs: number;
  statusCode: number | null;
  detail: string | null;
  uptime: number | null;
  checks: number;
  avgLatencyMs: number;
  recent: Array<{ t: number; ok: boolean; latencyMs: number }>;
}

export interface HealthIncident {
  name: string;
  at: number;
  latencyMs: number;
  statusCode: number | null;
  detail: string | null;
}

export interface OutcomeCounts {
  requests: number;
  ok: number;
  client4xx: number;
  rateLimited: number;
  server5xx: number;
  stale: number;
  network: number;
}

export interface ErrorPoint {
  t: number;
  requests: number;
  server5xx: number;
  rateLimited: number;
  client4xx: number;
  stale: number;
  overlayIssues: number;
}

export interface ErrorSummary {
  recentWindowMs: number;
  /** The errors chart's own bucket size (it reads hourly/daily rollups); older Workers leave it out. */
  bucketMs?: number;
  series: ErrorPoint[];
  totals: OutcomeCounts;
  recent: { worker: OutcomeCounts; upstream: OutcomeCounts; overlayIssues: number };
  routes: Array<OutcomeCounts & { route: string }>;
  upstream: Array<OutcomeCounts & { source: string }>;
  issueKinds: Array<{ kind: string; overlay: string; count: number }>;
  overlaysWithIssues: Array<{
    channel: string | null;
    overlay: string;
    owner: string;
    issue: string | null;
    at: number;
    count: number;
  }>;
}

export interface CronState {
  lastRunAt: number;
  ok: boolean;
  error: string | null;
  durationMs: number;
}

export interface AlertStatus {
  configured: boolean;
  intervalMinutes: number;
  windowMs: number;
  active: Array<{ key: string; title: string; detail: string; since: number; lastSentAt: number }>;
  lastCheckAt: number | null;
  lastSentAt: number | null;
  lastError: string | null;
}

export interface OpsDashboard {
  generatedAt: number;
  range: DashboardRange;
  rangeMs: number;
  bucketMs: number;
  live: LiveOverlaySummary;
  lastHeartbeatAt: number | null;
  lastSampleAt: number | null;
  cron?: CronState | null;
  errors?: ErrorSummary;
  alerts?: AlertStatus;
  concurrency: {
    series: ConcurrencyPoint[];
    peak: { overlays: number; owners: number; at: number } | null;
    peakOwners: number;
    averageOverlays: number;
    samples: number;
    byOverlay: Array<{ overlay: string; peakOverlays: number; peakOwners: number }>;
  };
  health: {
    intervalMinutes: number;
    windowMs: number;
    checks: HealthCheckSummary[];
    incidents: HealthIncident[];
  };
}

/** Loads the ops dashboard. `runChecks` takes a fresh sample and probes health first. */
export async function fetchOpsDashboard(
  token: string,
  range: DashboardRange,
  options: { runChecks?: boolean; signal?: AbortSignal } = {},
): Promise<OpsDashboard> {
  const url = new URL(`${getApiBaseUrl()}/analytics/dashboard`, window.location.origin);
  url.searchParams.set('range', range);
  const response = await fetch(url, {
    method: options.runChecks ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/json' },
    credentials: 'omit',
    signal: options.signal,
  });
  const body = (await response.json().catch(() => null)) as (OpsDashboard & { error?: string }) | null;

  if (!response.ok || !body) {
    throw Object.assign(new Error(body?.error ?? `Dashboard request failed with ${response.status}.`), {
      status: response.status,
    });
  }

  return body;
}

export interface UserPlace {
  at: number;
  country: string | null;
  region: string | null;
  city: string | null;
  network: string | null;
  browser: string | null;
  platform: string | null;
  path: string | null;
  /** The page URL itself (overlay link in OBS), secrets removed; null before URLs were recorded. */
  url?: string | null;
  /** App version and build number it ran (null before versions were recorded). */
  version?: string | null;
  build?: string | null;
  /**
   * Hashed network block (IPv4 /24, IPv6 /48), changes monthly. Equal keys mean the same
   * neighbourhood of addresses, usually the same home; never the address itself.
   */
  networkKey?: string | null;
}

/** What an install's overlay runs, from its latest load (or the link it copied). */
export interface UserSettings {
  at: number;
  path: string | null;
  sport: string | null;
  /** Comma-separated team codes, or "AUTO" to follow the schedule. */
  teams: string | null;
  mode: string | null;
  style: string | null;
  layout: string | null;
  goalAnimation: string | null;
  showClock: boolean | null;
  /** Goal horn on; null for loads recorded before sound was tracked. */
  sound: boolean | null;
}

export interface AdminUser {
  id: string;
  installId: string | null;
  channel: string | null;
  firstSeen: number | null;
  lastSeen: number;
  overlayLoads: number;
  settingsViews: number;
  linkCopies: number;
  /** Where the overlay itself (usually OBS) was last seen. */
  overlay: UserPlace | null;
  /** Where the settings page was last opened. */
  setup: UserPlace | null;
  settings?: UserSettings | null;
  live: Array<{
    overlay: string;
    since: number;
    lastSeen: number;
    issues: number;
    lastIssue: string | null;
    url?: string | null;
    version?: string | null;
    build?: string | null;
  }>;
}

export interface AdminUsers {
  generatedAt: number;
  days: number;
  limit: number;
  users: AdminUser[];
}

/** Admin-only, for debugging: one row per install with where it was last seen. */
export async function fetchAdminUsers(token: string, days: number, signal?: AbortSignal): Promise<AdminUsers> {
  const url = new URL(`${getApiBaseUrl()}/analytics/users`, window.location.origin);
  url.searchParams.set('days', String(days));
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/json' },
    credentials: 'omit',
    signal,
  });
  const body = (await response.json().catch(() => null)) as (AdminUsers & { error?: string }) | null;

  if (!response.ok || !body) {
    throw new Error(body?.error ?? `Users request failed with ${response.status}.`);
  }

  return body;
}

/** One request from Cloudflare's request logs, reduced to what the admin page shows. */
export interface LoggedRequest {
  id: string | null;
  at: number;
  method: string | null;
  path: string | null;
  status: number | null;
  outcome: string | null;
  durationMs: number | null;
  ip: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  network: string | null;
  browser: string | null;
  platform: string | null;
  obsVersion: string | null;
  /** "install": a heartbeat carrying this install; "network": same hashed IP block. */
  matchedBy: 'install' | 'network';
}

export interface LoggedRequests {
  generatedAt: number;
  hours: number;
  installId: string | null;
  /** Set when looked up by channel (overlays without an install ID, such as Globe links). */
  channel: string | null;
  /** How many hashed network blocks the install was seen on in the window. */
  networkKeys: number;
  /** Logged requests read to match by network. */
  scanned: number;
  /** False when the window had more logged requests than were read. */
  complete: boolean;
  requests: LoggedRequest[];
}

/** Admin-only: an install's requests in Cloudflare's request logs, read on demand, never stored. */
export async function fetchLoggedRequests(
  token: string,
  target: { installId: string } | { channel: string },
  hours: number,
  signal?: AbortSignal,
): Promise<LoggedRequests> {
  const url = new URL(`${getApiBaseUrl()}/analytics/users/requests`, window.location.origin);
  if ('installId' in target) url.searchParams.set('install', target.installId);
  else url.searchParams.set('channel', target.channel);
  url.searchParams.set('hours', String(hours));
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    signal,
  });
  const body = (await response.json().catch(() => null)) as (LoggedRequests & { error?: string }) | null;

  if (!response.ok || !body) {
    throw new Error(body?.error ?? `Logged requests failed with ${response.status}.`);
  }

  return body;
}

/** Sends a test message to the Discord alert webhook. Throws with the Worker's reason on failure. */
export async function sendTestAlert(token: string): Promise<void> {
  const response = await fetch(`${getApiBaseUrl()}/analytics/alerts/test`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/json' },
    credentials: 'omit',
  });
  const body = (await response.json().catch(() => null)) as { error?: string } | null;

  if (!response.ok) {
    throw new Error(body?.error ?? `Test alert failed with ${response.status}.`);
  }
}

/** Asks the Worker whether this Twitch token belongs to an admin account. */
export async function checkAdminAccess(
  twitchToken: string,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/analytics/access`, {
      headers: {
        Authorization: `Bearer ${twitchToken.trim()}`,
        Accept: 'application/json',
      },
      credentials: 'omit',
      signal,
    });

    if (!response.ok) {
      return false;
    }

    const body = (await response.json()) as { admin?: unknown };
    return body.admin === true;
  } catch {
    return false;
  }
}

export function getAnalyticsSummaryUrl(days: number): string {
  const url = new URL(`${getApiBaseUrl()}/analytics/summary`, window.location.origin);
  url.searchParams.set('days', String(days));
  return url.toString();
}

export async function fetchAnalyticsSummary(
  token: string,
  days: number,
  signal?: AbortSignal,
): Promise<AnalyticsSummary> {
  const url = new URL(getAnalyticsSummaryUrl(days));

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token.trim()}`,
      Accept: 'application/json',
    },
    signal,
  });

  if (!response.ok) {
    const serverError = await response
      .json()
      .then((body: { error?: unknown }) => (typeof body.error === 'string' ? body.error : null))
      .catch(() => null);

    if (response.status === 401 || response.status === 403) {
      throw new Error(serverError ?? 'Unauthorized. Connect with an admin Twitch account.');
    }

    if (response.status === 503) {
      throw new Error('Analytics are not configured on the Worker yet.');
    }

    throw new Error(`Analytics request failed with ${response.status}.`);
  }

  return response.json() as Promise<AnalyticsSummary>;
}
