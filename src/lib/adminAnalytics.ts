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
