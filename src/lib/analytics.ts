import { getApiBaseUrl } from './config';
import type { OverlayConfig } from './types';
import { buildLiveGoalOverlayUrl, buildOverlayUrl } from './urlState';

const INSTALL_ID_STORAGE_KEY = 'sport-live-feed-install-id';

export type AnalyticsEventType =
  | 'settings_opened'
  | 'overlay_link_copied'
  | 'overlay_loaded'
  | 'live_goal_overlay_loaded';

interface AnalyticsEventPayload {
  appVersion: string;
  buildNumber: string | null;
  eventType: AnalyticsEventType;
  installId: string;
  pathname: string;
  /** This page's URL (in OBS, the overlay link), without access tokens; for admin debugging. */
  url: string | null;
  settings: {
    hasUnlock: boolean;
    goalAnimation: OverlayConfig['goalAnimation'];
    layout: OverlayConfig['layout'];
    mode: OverlayConfig['mode'];
    muted: boolean;
    playoffsOnly: boolean;
    refreshSeconds: number;
    showClock: boolean;
    sport: OverlayConfig['sport'];
    style: OverlayConfig['style'];
    teamCount: number;
    teamsKey: string;
  };
}

interface TrackAnalyticsEventOptions {
  installId?: string | null;
  pathname?: string;
  search?: string;
}

// Never reported: query parameters that grant access.
const SECRET_URL_PARAMS = ['unlock', 'token', 'access_token', 'code', 'key'];

/** Set by the admin "Open" button: the page reproduces a streamer's setup without counting as them. */
export const ADMIN_PREVIEW_PARAM = 'adminPreview';

export function isAdminPreview(): boolean {
  try {
    return new URLSearchParams(window.location.search).has(ADMIN_PREVIEW_PARAM);
  } catch {
    return false;
  }
}

/** The current page URL without secrets, so the admin can open a streamer's exact setup. */
function getReportedPageUrl(): string | null {
  try {
    const url = new URL(window.location.href);
    for (const name of SECRET_URL_PARAMS) url.searchParams.delete(name);
    // Globe links keep their channel after # (/globe/<channel> redirects there); drop anything else.
    const channel = new URLSearchParams(url.hash.slice(1)).get('channel')?.trim().toLowerCase() ?? '';
    url.hash = /^[a-z0-9_]{1,25}$/.test(channel) ? new URLSearchParams({ channel }).toString() : '';
    return url.toString().slice(0, 1000);
  } catch {
    return null;
  }
}

function getLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function createInstallId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `install-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getTeamsKey(config: OverlayConfig): string {
  if (!config.teams.length) {
    return 'AUTO';
  }

  return [...config.teams].sort().join(',');
}

function buildEventPayload(
  eventType: AnalyticsEventType,
  config: OverlayConfig,
  installId: string,
  pathname: string,
): AnalyticsEventPayload {
  return {
    appVersion: __APP_VERSION__,
    buildNumber: __APP_BUILD_NUMBER__ || null,
    eventType,
    installId,
    pathname,
    url: getReportedPageUrl(),
    settings: {
      hasUnlock: Boolean(config.unlockToken),
      goalAnimation: config.goalAnimation,
      layout: config.layout,
      mode: config.mode,
      muted: config.muted,
      playoffsOnly: config.playoffsOnly,
      refreshSeconds: config.refreshSeconds,
      showClock: config.showClock,
      sport: config.sport,
      style: config.style,
      teamCount: config.teams.length,
      teamsKey: getTeamsKey(config),
    },
  };
}

export function getAnalyticsInstallId(): string {
  const storage = getLocalStorage();
  const existing = storage?.getItem(INSTALL_ID_STORAGE_KEY)?.trim();

  if (existing) {
    return existing;
  }

  const nextInstallId = createInstallId();
  storage?.setItem(INSTALL_ID_STORAGE_KEY, nextInstallId);
  return nextInstallId;
}

export function getInstallIdFromSearch(
  search = window.location.search,
): string | null {
  const installId = new URLSearchParams(search).get('install')?.trim();
  return installId || null;
}

export function buildTrackedOverlayUrl(
  config: OverlayConfig,
  installId = getAnalyticsInstallId(),
): string {
  const overlayUrl = new URL(buildOverlayUrl(config));
  overlayUrl.searchParams.set('install', installId);
  return overlayUrl.toString();
}

export function buildTrackedLiveGoalOverlayUrl(
  config: OverlayConfig,
  installId = getAnalyticsInstallId(),
): string {
  const overlayUrl = new URL(buildLiveGoalOverlayUrl(config));
  overlayUrl.searchParams.set('install', installId);
  return overlayUrl.toString();
}

export async function trackAnalyticsEvent(
  eventType: AnalyticsEventType,
  config: OverlayConfig,
  options: TrackAnalyticsEventOptions = {},
): Promise<void> {
  if (isAdminPreview()) {
    return;
  }

  const installId =
    options.installId?.trim() ||
    getInstallIdFromSearch(options.search) ||
    getAnalyticsInstallId();

  const payload = buildEventPayload(
    eventType,
    config,
    installId,
    options.pathname ?? window.location.pathname,
  );

  try {
    await fetch(`${getApiBaseUrl()}/analytics/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      keepalive: true,
    });
  } catch {
    // Analytics are intentionally best-effort and should never block the app.
  }
}

export type OverlayPresenceKind = 'game-score' | 'scoreboard' | 'globe';

export interface OverlayHeartbeatOptions {
  overlay: OverlayPresenceKind;
  installId?: string | null;
  channel?: string | null;
  profileId?: string | null;
}

const OVERLAY_HEARTBEAT_INTERVAL_MS = 60_000;
const MAX_ISSUE_KINDS = 20;

// Problems this overlay hit since the last heartbeat, e.g. { "score:429": 2 }.
// Only collected while a heartbeat is running, so other pages pay nothing.
const pendingIssues = new Map<string, number>();
let lastIssue: string | null = null;
let issueTrackingActive = false;

/** Records a problem the overlay ran into; it is sent with the next heartbeat. */
export function reportOverlayIssue(kind: string): void {
  if (!issueTrackingActive) {
    return;
  }

  const normalized = kind.toLowerCase().replace(/[^a-z0-9:-]/g, '-').slice(0, 40);

  if (!normalized || (!pendingIssues.has(normalized) && pendingIssues.size >= MAX_ISSUE_KINDS)) {
    return;
  }

  pendingIssues.set(normalized, (pendingIssues.get(normalized) ?? 0) + 1);
  lastIssue = normalized;
}

/** Short name for an API path, used in issue kinds such as "score:500". */
function getApiRouteLabel(path: string): string {
  if (/\/(?:soccer\/)?score\//.test(path)) return path.includes('/soccer/') ? 'soccer-score' : 'score';
  if (/\/(?:soccer\/)?schedule\//.test(path)) return path.includes('/soccer/') ? 'soccer-schedule' : 'schedule';
  if (path.includes('/globe/profiles/')) return 'globe-profile';
  if (path.includes('/globe/checkins')) return 'globe-checkins';
  if (path.includes('/globe/')) return 'globe';
  if (path.includes('game-score-profile')) return 'profile';
  if (path.includes('/twitch/')) return 'twitch';
  return 'api';
}

/**
 * Watches the overlay's own calls to our API and counts failed ones, plus
 * uncaught script errors. Returns a function that undoes the patch.
 */
function watchOverlayErrors(heartbeatUrl: string): () => void {
  const apiBase = getApiBaseUrl();
  const originalFetch = window.fetch;

  const trackedFetch: typeof window.fetch = async (input, init) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const isApiCall = target.startsWith(apiBase) && !target.startsWith(heartbeatUrl);

    try {
      const response = await originalFetch(input, init);

      if (isApiCall && !response.ok && response.status !== 404) {
        reportOverlayIssue(`${getApiRouteLabel(target.slice(apiBase.length))}:${response.status}`);
      } else if (isApiCall && response.headers.get('X-Upstream-Stale') === '1') {
        reportOverlayIssue(`${getApiRouteLabel(target.slice(apiBase.length))}:stale`);
      }

      return response;
    } catch (error) {
      if (isApiCall && !(error instanceof DOMException && error.name === 'AbortError')) {
        reportOverlayIssue(`${getApiRouteLabel(target.slice(apiBase.length))}:network`);
      }

      throw error;
    }
  };

  const onError = () => reportOverlayIssue('script-error');
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason as { name?: unknown } | null;

    if (reason?.name !== 'AbortError') {
      reportOverlayIssue('unhandled-rejection');
    }
  };

  window.fetch = trackedFetch;
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  issueTrackingActive = true;

  return () => {
    if (window.fetch === trackedFetch) {
      window.fetch = originalFetch;
    }

    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    issueTrackingActive = false;
    pendingIssues.clear();
    lastIssue = null;
  };
}

/**
 * Reports this overlay instance as live every minute so the admin page can show
 * concurrent overlays, along with any errors it hit since the last beat.
 * Returns a cleanup function that stops the heartbeat and tells the worker the
 * instance is gone.
 */
export function startOverlayHeartbeat(options: OverlayHeartbeatOptions): () => void {
  if (isAdminPreview()) {
    return () => undefined;
  }

  const instanceId = createInstallId();
  const installId = options.installId?.trim() || null;
  const heartbeatPath = `${getApiBaseUrl()}/analytics/heartbeat`;
  const channel = options.channel?.trim().toLowerCase() || null;
  // The install (else the channel, for Globe links) also goes in the URL: Cloudflare's request
  // logs keep URLs but not bodies, so the admin page can find this overlay's logged heartbeats.
  const url = installId
    ? `${heartbeatPath}?install=${encodeURIComponent(installId)}`
    : channel
      ? `${heartbeatPath}?channel=${encodeURIComponent(channel)}`
      : heartbeatPath;
  const basePayload = {
    instanceId,
    overlay: options.overlay,
    installId,
    channel,
    profileId: options.profileId?.trim() || null,
    url: getReportedPageUrl(),
    // Which build is running now: auto-update reloads send no load event, only heartbeats.
    appVersion: __APP_VERSION__,
    buildNumber: __APP_BUILD_NUMBER__ || null,
  };
  let stopped = false;
  const stopWatching = watchOverlayErrors(heartbeatPath);

  const beat = () => {
    // Take the counts now; put them back if this heartbeat doesn't arrive.
    const issues = Object.fromEntries(pendingIssues);
    const issueKind = lastIssue;
    pendingIssues.clear();

    const restore = () => {
      for (const [kind, count] of Object.entries(issues)) {
        reportOverlayIssueCount(kind, count);
      }
    };

    void fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        Object.keys(issues).length ? { ...basePayload, issues, lastIssue: issueKind } : basePayload,
      ),
      keepalive: true,
    })
      .then((response) => {
        if (!response.ok) restore();
      })
      .catch(restore);
  };

  const end = () => {
    if (stopped) {
      return;
    }

    stopped = true;
    window.clearInterval(intervalId);
    window.removeEventListener('pagehide', end);
    stopWatching();
    const body = JSON.stringify({ ...basePayload, ended: true });

    try {
      if (navigator.sendBeacon?.(url, body)) {
        return;
      }
    } catch {
      // Fall through to fetch.
    }

    void fetch(url, { method: 'POST', body, keepalive: true }).catch(() => undefined);
  };

  beat();
  const intervalId = window.setInterval(beat, OVERLAY_HEARTBEAT_INTERVAL_MS);
  window.addEventListener('pagehide', end);

  return end;
}

function reportOverlayIssueCount(kind: string, count: number): void {
  if (!issueTrackingActive) {
    return;
  }

  pendingIssues.set(kind, (pendingIssues.get(kind) ?? 0) + count);
}
