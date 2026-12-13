import { handleDancefloor, handleSharedTwitch, sharedTwitchCors, sharedTwitchIdentity, type DancefloorEnv } from './dancefloor/api';
export { DancefloorRoom } from './dancefloor/object';
const NHL_API_BASE = 'https://api-web.nhle.com/v1';
const ESPN_SOCCER_SCOREBOARD_URL =
  'https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard';
const ESPN_FOOTBALL_BASE = 'https://site.api.espn.com/apis/site/v2/sports/football';
// Each football league is its own sport in the app: team codes repeat across leagues (MIA).
// ESPN's scoreboard with no date gives the league's current week, which is what a weekly sport needs.
const FOOTBALL_LEAGUES = {
  nfl: { path: 'nfl', label: 'NFL', query: '', freshSeconds: 5 },
  // groups=80 is every FBS game; without it ESPN lists only games with ranked teams.
  // ~800 KB to parse (vs ~180 KB for the NFL), so refreshed less often to stay in the CPU budget.
  ncaaf: { path: 'college-football', label: 'NCAAF', query: 'groups=80&limit=300', freshSeconds: 10 },
  ufl: { path: 'ufl', label: 'UFL', query: '', freshSeconds: 5 },
} as const;
type FootballSport = keyof typeof FOOTBALL_LEAGUES;
const FOOTBALL_SPORTS = Object.keys(FOOTBALL_LEAGUES) as FootballSport[];

function isFootballSport(value: unknown): value is FootballSport {
  return typeof value === 'string' && Object.hasOwn(FOOTBALL_LEAGUES, value);
}

function footballScoreboardUrl(sport: FootballSport): string {
  const league = FOOTBALL_LEAGUES[sport];
  return `${ESPN_FOOTBALL_BASE}/${league.path}/scoreboard${league.query ? `?${league.query}` : ''}`;
}
const TWITCH_AUTHORIZE_URL = 'https://id.twitch.tv/oauth2/authorize';
const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const TWITCH_VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';
const TWITCH_FOLLOWED_CHANNELS_URL = 'https://api.twitch.tv/helix/channels/followed';
const SESSION_COOKIE_NAME = 'twitch_gate_session';
const OAUTH_STATE_COOKIE_NAME = 'twitch_oauth_state';

interface Env extends DancefloorEnv {
  ANALYTICS_DB?: D1Database;
  ANALYTICS_READ_TOKEN?: string;
  // Comma-separated Twitch logins allowed to read analytics via "Connect with Twitch".
  ADMIN_TWITCH_LOGINS?: string;
  SOCCER_SCOREBOARD_URL?: string;
  TWITCH_GATE_ENABLED?: string;
  // Twitch user ID of the channel viewers must follow to pass the gate.
  TWITCH_BROADCASTER_ID?: string;
  TWITCH_ALLOWED_ORIGIN?: string;
  TWITCH_CLIENT_ID?: string;
  TWITCH_CLIENT_SECRET?: string;
  TWITCH_REDIRECT_URI?: string;
  TWITCH_SESSION_SECRET?: string;
  TWITCH_SESSION_TTL_SECONDS?: string;
  TWITCH_SUCCESS_REDIRECT_URL?: string;
  // Secret: Discord webhook that receives error-spike alerts. Unset = no alerts.
  DISCORD_ALERT_WEBHOOK_URL?: string;
  // Optional link to the admin page, added to alerts.
  ADMIN_DASHBOARD_URL?: string;
  // Secret: keys the hashed network block (IPv4 /24, IPv6 /48) stored for admin grouping. Unset = none stored.
  NETWORK_HASH_SECRET?: string;
  // Admin "Logged requests": reads this worker's Cloudflare request logs (Workers Logs).
  // Secret: API token with "Workers Observability Read" only. Unset = the feature is off.
  CF_OBSERVABILITY_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
}

let networkHashKey: { secret: string; key: Promise<CryptoKey> } | null = null;

/**
 * The network part of an address: IPv4 /24 ("v4:24.48.12") or IPv6 /48 ("v6:2607:fa49:1a2b").
 * The rest of the address is dropped before anything is hashed or stored.
 */
function getIpNetworkPrefix(ip: string): string | null {
  const v4 = ip.match(/^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/i);

  if (v4) {
    return `v4:${v4[1]}.${v4[2]}.${v4[3]}`;
  }

  const address = ip.toLowerCase().split('%')[0];
  const halves = address.split('::');

  if (!address.includes(':') || halves.length > 2) {
    return null;
  }

  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;

  if (halves.length === 2 ? missing < 1 : missing !== 0) {
    return null;
  }

  const groups = [...head, ...Array<string>(missing).fill('0'), ...tail];

  if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) {
    return null;
  }

  return `v6:${groups.slice(0, 3).map((group) => parseInt(group, 16).toString(16)).join(':')}`;
}

/**
 * A short key shared by requests from the same network block in the same month, so the
 * admin Users table can group installs (OBS and the setup browser, or a reinstall).
 * HMAC with a secret: the key can't be turned back into an address. It changes each
 * month, so installs can't be linked across months by it. Admin-only.
 */
async function getNetworkKey(request: Request, env: Env, now: number): Promise<string | null> {
  return hashNetworkOfIp(request.headers.get('CF-Connecting-IP'), env, now);
}

/** The network key of any address, as of a given time (the month is part of the key). */
async function hashNetworkOfIp(ipValue: string | null | undefined, env: Env, now: number): Promise<string | null> {
  const secret = env.NETWORK_HASH_SECRET?.trim();
  const ip = ipValue?.trim();
  const prefix = ip ? getIpNetworkPrefix(ip) : null;

  if (!secret || !prefix) {
    return null;
  }

  try {
    if (networkHashKey?.secret !== secret) {
      networkHashKey = {
        secret,
        key: crypto.subtle.importKey(
          'raw',
          new TextEncoder().encode(secret),
          { name: 'HMAC', hash: 'SHA-256' },
          false,
          ['sign'],
        ),
      };
    }

    const month = new Date(now).toISOString().slice(0, 7);
    const signature = await crypto.subtle.sign(
      'HMAC',
      await networkHashKey.key,
      new TextEncoder().encode(`${month}|${prefix}`),
    );

    return [...new Uint8Array(signature).slice(0, 8)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    networkHashKey = null;
    return null;
  }
}

interface NormalizedNamedValue {
  default: string;
}

interface NormalizedTeamRecord {
  id: number;
  abbrev: string;
  score?: number;
  commonName?: NormalizedNamedValue;
  placeName?: NormalizedNamedValue;
  logo?: string;
  darkLogo?: string;
  record?: string;
}

interface NormalizedGame {
  id: number;
  sport: 'soccer' | FootballSport;
  leagueName?: string;
  statusDetail?: string;
  season: number;
  gameType: number;
  gameState: string;
  gameDate?: string;
  startTimeUTC: string;
  awayTeam: NormalizedTeamRecord;
  homeTeam: NormalizedTeamRecord;
  clock?: {
    timeRemaining: string;
    secondsRemaining: number;
    running: boolean;
    inIntermission: boolean;
  } | null;
  periodDescriptor?: {
    number: number;
    periodType: string;
    maxRegulationPeriods?: number;
  };
  tvBroadcasts?: Array<{ market: string; network: string }>;
  /** Football: who has the ball and the down, e.g. "3rd & 4 at KC 35". */
  football?: {
    possession?: 'away' | 'home';
    downDistance?: string;
    redZone?: boolean;
  };
}

interface EspnFootballScoreboard {
  events?: EspnFootballEvent[];
}

interface EspnFootballEvent {
  id?: string;
  date?: string;
  name?: string;
  season?: { year?: number; type?: number };
  status?: EspnSoccerEvent['status'];
  competitions?: Array<{
    status?: EspnSoccerEvent['status'];
    notes?: Array<{ headline?: string }>;
    broadcasts?: Array<{ market?: string; names?: string[] }>;
    situation?: {
      possession?: string;
      downDistanceText?: string;
      shortDownDistanceText?: string;
      isRedZone?: boolean;
    };
    competitors?: Array<
      EspnSoccerCompetitor & {
        records?: Array<{ type?: string; summary?: string }>;
        curatedRank?: { current?: number };
        team?: EspnSoccerCompetitor['team'] & { logoDark?: string };
      }
    >;
  }>;
}

interface EspnSoccerScoreboard {
  leagues?: Array<{ name?: string; abbreviation?: string }>;
  events?: EspnSoccerEvent[];
}

interface EspnSoccerEvent {
  id?: string;
  uid?: string;
  date?: string;
  name?: string;
  shortName?: string;
  season?: { year?: number; type?: number };
  status?: {
    clock?: number;
    displayClock?: string;
    period?: number;
    type?: {
      completed?: boolean;
      description?: string;
      detail?: string;
      name?: string;
      shortDetail?: string;
      state?: string;
    };
  };
  competitions?: Array<{
    altGameNote?: string;
    status?: EspnSoccerEvent['status'];
    competitors?: EspnSoccerCompetitor[];
  }>;
}

interface EspnSoccerCompetitor {
  homeAway?: string;
  score?: string;
  team?: {
    id?: string;
    abbreviation?: string;
    displayName?: string;
    location?: string;
    name?: string;
    shortDisplayName?: string;
    logo?: string;
    logos?: Array<{ href?: string }>;
  };
}

interface TwitchTokenResponse {
  access_token: string;
  refresh_token?: string;
  scope?: string[];
  token_type: string;
}

interface TwitchFollowedChannelsResponse {
  data?: Array<{ broadcaster_id: string }>;
}

interface TwitchValidationResponse {
  client_id: string;
  expires_in: number;
  login: string;
  scopes: string[];
  user_id: string;
}

interface TwitchGateSession {
  entitled: boolean;
  exp: number;
  login: string;
  sub: string;
}

interface TwitchGateGrant {
  entitled: boolean;
  exp: number;
  sub: string;
}

interface GameScoreProfileConfig {
  sport: 'nhl' | 'soccer' | FootballSport;
  mode: 'auto' | 'manual';
  style: 'broadcast' | 'classic' | 'minimal' | 'arena';
  layout: 'compact' | 'stacked';
  goalAnimation: 'logo-storm' | 'jumbotron' | 'logo-rain';
  teams: string[];
  gameId?: number;
  refreshSeconds: number;
  playoffsOnly: boolean;
  showClock: boolean;
  muted: boolean;
  showCredit: true;
}

interface GameScoreProfileRow {
  public_profile_id: string;
  config_json: string;
  updated_at: number;
}

interface OAuthStatePayload {
  nonce: string;
  returnTo: string;
}

interface AnalyticsEventPayload {
  appVersion?: unknown;
  buildNumber?: unknown;
  eventType?: unknown;
  installId?: unknown;
  pathname?: unknown;
  settings?: unknown;
}

interface AnalyticsSettingsPayload {
  hasUnlock?: unknown;
  goalAnimation?: unknown;
  muted?: unknown;
  sport?: unknown;
  layout?: unknown;
  mode?: unknown;
  playoffsOnly?: unknown;
  refreshSeconds?: unknown;
  showClock?: unknown;
  style?: unknown;
  teamCount?: unknown;
  teamsKey?: unknown;
}

interface AnalyticsEventRecord {
  asOrganization: string;
  browserFamily: string;
  appVersion: string | null;
  buildNumber: string | null;
  city: string;
  country: string;
  eventType: string;
  goalAnimation: string | null;
  hasUnlock: number;
  installId: string;
  muted: number | null;
  sport: string | null;
  layout: string;
  mode: string;
  pathname: string;
  /** Full page URL the event came from (the OBS overlay link), unlock token removed. */
  pageUrl: string | null;
  playoffsOnly: number;
  platform: string;
  recordedAt: number;
  refreshSeconds: number;
  region: string;
  showClock: number;
  style: string;
  teamCount: number;
  teamsKey: string;
  timezone: string;
}

interface AnalyticsTableColumnRow {
  name?: unknown;
}

interface GlobeCheckInPayload {
  sessionId?: unknown;
  viewerName?: unknown;
  locationQuery?: unknown;
}

interface GlobeGeocodeResult {
  displayLocation: string;
  latitude: number;
  longitude: number;
  country: string | null;
  region: string | null;
}

interface GlobeCheckInRecord {
  id: string;
  sessionId: string;
  viewerName: string;
  locationQuery: string;
  displayLocation: string;
  latitude: number;
  longitude: number;
  country?: string;
  region?: string;
  createdAt: number;
  updatedAt: number;
}

interface NominatimAddress {
  country?: string;
  state?: string;
  province?: string;
  region?: string;
  county?: string;
}

interface NominatimSearchResult {
  display_name?: string;
  lat?: string;
  lon?: string;
  address?: NominatimAddress;
}

interface WorkerRequestCfProperties {
  asOrganization?: string | null;
  city?: string | null;
  country?: string | null;
  region?: string | null;
  timezone?: string | null;
}

const ANALYTICS_EVENT_TYPES = new Set([
  'settings_opened',
  'overlay_link_copied',
  'overlay_loaded',
  'live_goal_overlay_loaded',
  'globe_settings_opened',
  'globe_overlay_loaded',
  'globe_link_copied',
  'globe_marker_added',
]);
const ANALYTICS_GOAL_ANIMATIONS = new Set(['logo-storm', 'jumbotron', 'logo-rain']);
const ANALYTICS_LAYOUTS = new Set(['compact', 'stacked']);
const ANALYTICS_MODES = new Set(['auto', 'manual']);
const ANALYTICS_STYLES = new Set(['broadcast', 'classic', 'minimal', 'arena']);

function buildPublicCorsHeaders(): Headers {
  const headers = new Headers();
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type');
  headers.set('Access-Control-Max-Age', '86400');
  return headers;
}

function buildAuthCorsHeaders(request: Request, env: Env): Headers {
  const headers = new Headers();
  const origin =
    env.TWITCH_ALLOWED_ORIGIN?.trim() ||
    request.headers.get('Origin') ||
    new URL(request.url).origin;

  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type');
  headers.set('Access-Control-Max-Age', '86400');
  headers.set('Vary', 'Origin');
  return headers;
}

function buildAnalyticsCorsHeaders(): Headers {
  const headers = buildPublicCorsHeaders();
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  return headers;
}

function buildGlobeCorsHeaders(): Headers {
  const headers = buildPublicCorsHeaders();
  headers.set('Access-Control-Allow-Methods', 'DELETE, GET, POST, PUT, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  return headers;
}

function jsonResponse(
  body: unknown,
  headers: Headers,
  status = 200,
): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), {
    status,
    headers: responseHeaders,
  });
}

function isTwitchGateEnabled(env: Env): boolean {
  return env.TWITCH_GATE_ENABLED === 'true';
}

function getAnalyticsDb(env: Env): D1Database | null {
  return env.ANALYTICS_DB ?? null;
}

function getProfileDb(env: Env): D1Database | null {
  return env.ANALYTICS_DB ?? null;
}

function getSessionTtlSeconds(env: Env): number {
  const rawValue = Number(env.TWITCH_SESSION_TTL_SECONDS ?? '86400');
  return Number.isFinite(rawValue) && rawValue > 0 ? rawValue : 86_400;
}

function getAllowedString(value: unknown, allowedValues: Set<string>): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim();

  if (!normalized || !allowedValues.has(normalized)) {
    return null;
  }

  return normalized;
}

function getOptionalString(
  value: unknown,
  fallback: string | null,
  maxLength: number,
): string | null {
  if (typeof value !== 'string') {
    return fallback;
  }

  const normalized = value.trim();

  if (!normalized) {
    return fallback;
  }

  return normalized.slice(0, maxLength);
}

function getBooleanFlag(value: unknown): number {
  return value === true || value === 1 || value === '1' ? 1 : 0;
}

function getInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const numericValue = Number(value);

  if (!Number.isFinite(numericValue)) {
    return fallback;
  }

  return Math.max(minimum, Math.min(maximum, Math.round(numericValue)));
}

function getCount(value: unknown): number {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : 0;
}

function normalizeAnalyticsDimension(
  value: string | null | undefined,
  fallback = 'Unknown',
  maxLength = 80,
): string {
  const normalized = value?.trim();

  if (!normalized) {
    return fallback;
  }

  return normalized.slice(0, maxLength);
}

function getRequestCfProperties(
  request: Request,
): WorkerRequestCfProperties | null {
  const requestWithCf = request as Request & { cf?: WorkerRequestCfProperties };
  return requestWithCf.cf ?? null;
}

function inferBrowserFamily(userAgent: string): string {
  const normalizedUserAgent = userAgent.toLowerCase();

  if (!normalizedUserAgent) {
    return 'Unknown';
  }

  if (normalizedUserAgent.includes('obs')) {
    return 'OBS Studio';
  }

  if (normalizedUserAgent.includes('edg/')) {
    return 'Microsoft Edge';
  }

  if (normalizedUserAgent.includes('opr/') || normalizedUserAgent.includes('opera')) {
    return 'Opera';
  }

  if (
    normalizedUserAgent.includes('chrome/') &&
    !normalizedUserAgent.includes('edg/') &&
    !normalizedUserAgent.includes('opr/')
  ) {
    return 'Chrome';
  }

  if (
    normalizedUserAgent.includes('safari/') &&
    !normalizedUserAgent.includes('chrome/') &&
    !normalizedUserAgent.includes('chromium/')
  ) {
    return 'Safari';
  }

  if (normalizedUserAgent.includes('firefox/')) {
    return 'Firefox';
  }

  return 'Other';
}

function inferPlatform(userAgent: string): string {
  const normalizedUserAgent = userAgent.toLowerCase();

  if (!normalizedUserAgent) {
    return 'Unknown';
  }

  if (normalizedUserAgent.includes('windows')) {
    return 'Windows';
  }

  if (normalizedUserAgent.includes('android')) {
    return 'Android';
  }

  if (
    normalizedUserAgent.includes('iphone') ||
    normalizedUserAgent.includes('ipad') ||
    normalizedUserAgent.includes('ios')
  ) {
    return 'iOS';
  }

  if (
    normalizedUserAgent.includes('mac os x') ||
    normalizedUserAgent.includes('macintosh')
  ) {
    return 'macOS';
  }

  if (normalizedUserAgent.includes('cros')) {
    return 'ChromeOS';
  }

  if (normalizedUserAgent.includes('linux')) {
    return 'Linux';
  }

  return 'Other';
}

function getBearerToken(request: Request): string | null {
  const authorizationHeader = request.headers.get('Authorization');

  if (!authorizationHeader?.startsWith('Bearer ')) {
    return null;
  }

  const token = authorizationHeader.slice('Bearer '.length).trim();
  return token || null;
}

function buildLatestAnalyticsBreakdownQuery(columnName: string): string {
  return `
    WITH latest_configs AS (
      SELECT
        install_id,
        ${columnName} AS value,
        ROW_NUMBER() OVER (
          PARTITION BY install_id
          ORDER BY recorded_at DESC, id DESC
        ) AS row_number
      FROM analytics_events
      WHERE recorded_at >= ?
    )
    SELECT value, COUNT(*) AS count
    FROM latest_configs
    WHERE row_number = 1
    GROUP BY value
    ORDER BY count DESC, value ASC
  `;
}

function parseAnalyticsEventRecord(
  payload: unknown,
  request: Request,
): AnalyticsEventRecord | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const eventPayload = payload as AnalyticsEventPayload;
  const settings =
    eventPayload.settings && typeof eventPayload.settings === 'object'
      ? (eventPayload.settings as AnalyticsSettingsPayload)
      : {};
  const eventType = getAllowedString(
    eventPayload.eventType,
    ANALYTICS_EVENT_TYPES,
  );
  const installId = getOptionalString(eventPayload.installId, null, 128);

  if (!eventType || !installId) {
    return null;
  }

  const requestCf = getRequestCfProperties(request);
  const userAgent = request.headers.get('User-Agent') ?? '';

  return {
    asOrganization: normalizeAnalyticsDimension(
      requestCf?.asOrganization,
      'Unknown network',
      120,
    ),
    appVersion: getOptionalString(eventPayload.appVersion, null, 32),
    buildNumber: getOptionalString(eventPayload.buildNumber, null, 32),
    browserFamily: inferBrowserFamily(userAgent),
    city: normalizeAnalyticsDimension(requestCf?.city, 'Unknown city', 80),
    country: normalizeAnalyticsDimension(requestCf?.country, 'Unknown country', 32),
    eventType,
    goalAnimation: getAllowedString(settings.goalAnimation, ANALYTICS_GOAL_ANIMATIONS),
    hasUnlock: getBooleanFlag(settings.hasUnlock),
    installId,
    muted: typeof settings.muted === 'boolean' ? Number(settings.muted) : null,
    sport: getAllowedString(settings.sport, ANALYTICS_SPORTS),
    layout:
      getAllowedString(settings.layout, ANALYTICS_LAYOUTS) ?? 'compact',
    mode: getAllowedString(settings.mode, ANALYTICS_MODES) ?? 'auto',
    pathname: getOptionalString(eventPayload.pathname, '/', 120) ?? '/',
    pageUrl: normalizePageUrl((eventPayload as { url?: unknown }).url),
    playoffsOnly: getBooleanFlag(settings.playoffsOnly),
    platform: inferPlatform(userAgent),
    recordedAt: Date.now(),
    refreshSeconds: getInteger(settings.refreshSeconds, 10, 1, 60),
    region: normalizeAnalyticsDimension(requestCf?.region, 'Unknown region', 80),
    showClock: getBooleanFlag(settings.showClock),
    style:
      getAllowedString(settings.style, ANALYTICS_STYLES) ?? 'broadcast',
    teamCount: getInteger(settings.teamCount, 0, 0, 32),
    teamsKey: getOptionalString(settings.teamsKey, 'AUTO', 120) ?? 'AUTO',
    timezone: normalizeAnalyticsDimension(requestCf?.timezone, 'Unknown timezone', 80),
  };
}

async function getAnalyticsTableColumns(db: D1Database): Promise<Set<string>> {
  const result = await db
    .prepare('PRAGMA table_info(analytics_events)')
    .all<AnalyticsTableColumnRow>();

  return new Set(
    (result.results ?? [])
      .map((row) => (typeof row.name === 'string' ? row.name : null))
      .filter((columnName): columnName is string => Boolean(columnName)),
  );
}

const ANALYTICS_SPORTS = new Set<string>(['nhl', 'soccer', ...FOOTBALL_SPORTS]);
const PAGE_URL_MAX_LENGTH = 1000;
// Query parameters that grant access; never stored.
const PAGE_URL_SECRET_PARAMS = ['unlock', 'token', 'access_token', 'code', 'key'];

/** The page URL a client reported, for debugging: http(s) only, secrets dropped, capped. */
/** Keeps only `#channel=<login>` (Globe links carry their channel there); drops anything else after #. */
function keepChannelHash(hash: string): string {
  const channel = new URLSearchParams(hash.replace(/^#/, '')).get('channel')?.trim().toLowerCase() ?? '';
  return /^[a-z0-9_]{1,25}$/.test(channel) ? new URLSearchParams({ channel }).toString() : '';
}

function normalizePageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 4000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    for (const name of PAGE_URL_SECRET_PARAMS) url.searchParams.delete(name);
    url.hash = keepChannelHash(url.hash);
    const text = url.toString();
    return text.length <= PAGE_URL_MAX_LENGTH ? text : null;
  } catch {
    return null;
  }
}
// Settings added after the table was first created; nullable, so old rows read as unknown.
const ANALYTICS_SETTING_COLUMNS: Array<[string, string]> = [
  ['sport', 'TEXT'],
  ['goal_animation', 'TEXT'],
  ['muted', 'INTEGER'],
  ['page_url', 'TEXT'],
  // Hashed network block, for grouping installs in the admin Users table.
  ['network_key', 'TEXT'],
];

async function ensureAnalyticsSettingColumns(db: D1Database, columns: Set<string>): Promise<Set<string>> {
  for (const [name, definition] of ANALYTICS_SETTING_COLUMNS) {
    if (columns.has(name)) continue;
    try {
      await db.prepare(`ALTER TABLE analytics_events ADD COLUMN ${name} ${definition}`).run();
    } catch {
      // Another request may have added it first.
    }
    columns.add(name);
  }
  return columns;
}

function hasAnalyticsColumn(
  columnNames: Set<string>,
  columnName: string,
): boolean {
  return columnNames.has(columnName);
}

async function fetchOptionalAnalyticsBreakdown(
  db: D1Database,
  columnNames: Set<string>,
  columnName: string,
  since: number,
): Promise<Array<{ count: number; value: string }>> {
  if (!hasAnalyticsColumn(columnNames, columnName)) {
    return [];
  }

  return fetchAnalyticsBreakdown(db, columnName, since);
}

async function fetchAnalyticsBreakdown(
  db: D1Database,
  columnName: string,
  since: number,
): Promise<Array<{ count: number; value: string }>> {
  const result = await db
    .prepare(buildLatestAnalyticsBreakdownQuery(columnName))
    .bind(since)
    .all<Record<string, unknown>>();

  return (result.results ?? []).map((row) => ({
    count: getCount(row.count),
    value:
      row.value === null || typeof row.value === 'undefined'
        ? 'Unknown'
        : String(row.value),
  }));
}

const STALE_FALLBACK_SECONDS = 3600;
// After the NHL refuses a call (429/5xx) the Worker stops asking for a while,
// doubling the pause on each refusal in a row: 20 s, 40 s, 80 s ... up to 5 min.
const UPSTREAM_COOLDOWN_SECONDS = 20;
// Short cap: the NHL refuses Cloudflare's shared addresses in waves, and a long
// backoff kept overlays frozen for minutes after it let requests through again.
const UPSTREAM_COOLDOWN_MAX_SECONDS = 60;
const UPSTREAM_STRIKE_MEMORY_SECONDS = 15 * 60;

/** Today's date (YYYY-MM-DD) in Eastern time, the NHL's day. */
function formatNhlToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * How long a response stays fresh. The NHL itself only refreshes scores every
 * ~19 s and schedules every ~14 s, so asking more often just burns its rate limit.
 */
function buildCacheTtl(pathname: string): number {
  const date = pathname.match(/\/(\d{4}-\d{2}-\d{2})$/)?.[1];

  // A past day (the overlay always asks for yesterday too) barely changes.
  if (date && date < formatNhlToday()) {
    return 60;
  }

  if (pathname.includes('/score/')) {
    return 20;
  }

  return 30;
}

function mergeProxyHeaders(response: Response, pathname: string): Headers {
  const headers = buildPublicCorsHeaders();
  headers.set(
    'Content-Type',
    response.headers.get('Content-Type') ?? 'application/json',
  );
  headers.set('Cache-Control', `public, max-age=${buildCacheTtl(pathname)}`);
  return headers;
}

function formatIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  const nextDate = new Date(date);
  nextDate.setUTCDate(nextDate.getUTCDate() + days);
  return nextDate;
}

function parseScoreDate(pathname: string): Date {
  const rawDate = pathname.split('/').at(-1);

  if (!rawDate || rawDate === 'now') {
    return new Date();
  }

  const parsedDate = new Date(`${rawDate}T12:00:00Z`);
  return Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
}

function formatEspnDate(date: Date): string {
  return formatIsoDate(date).replace(/-/g, '');
}

function hashString(value: string): number {
  let hash = 0;

  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }

  return hash;
}

function normalizeSoccerTeam(
  competitor: EspnSoccerCompetitor | undefined,
): NormalizedTeamRecord {
  const team = competitor?.team ?? {};
  const displayName =
    team.displayName?.trim() ||
    team.shortDisplayName?.trim() ||
    team.name?.trim() ||
    team.abbreviation?.trim() ||
    'TBD';
  const abbrev =
    team.abbreviation?.trim().toUpperCase() ||
    team.shortDisplayName?.trim().slice(0, 3).toUpperCase() ||
    displayName.slice(0, 3).toUpperCase();
  const rawId = Number(team.id);
  const logo = team.logo || team.logos?.find((candidate) => candidate.href)?.href;

  return {
    id: Number.isFinite(rawId) ? rawId : hashString(displayName),
    abbrev,
    score: Number(competitor?.score ?? 0),
    commonName: { default: displayName },
    placeName: { default: team.location?.trim() || displayName },
    logo,
    darkLogo: logo,
  };
}

function normalizeSoccerGameState(status: EspnSoccerEvent['status']): string {
  const statusType = status?.type;

  if (statusType?.completed) {
    return 'FINAL';
  }

  if (statusType?.state === 'in') {
    return 'LIVE';
  }

  if (statusType?.state === 'post') {
    return 'FINAL';
  }

  return 'PRE';
}

function normalizeSoccerPeriodType(status: EspnSoccerEvent['status']): string {
  const description = status?.type?.description?.toLowerCase() ?? '';
  const name = status?.type?.name?.toLowerCase() ?? '';

  if (description.includes('half') || name.includes('halftime')) {
    return 'HALFTIME';
  }

  if (description.includes('pen') || name.includes('pen')) {
    return 'PENALTY_SHOOTOUT';
  }

  if (description.includes('extra') || name.includes('extra')) {
    return 'EXTRA_TIME';
  }

  return 'REG';
}

function formatSoccerClock(status: EspnSoccerEvent['status']): string {
  const displayClock = status?.displayClock
    ?.trim()
    .replace(/[’′`]/g, "'")
    .replace(/\s+/g, '')
    .replace(/min(?:ute)?s?$/i, '');

  if (displayClock) {
    const timeMatch = displayClock.match(/^(\d+):(\d{1,2})$/);

    if (timeMatch) {
      return `${timeMatch[1]}:${timeMatch[2].padStart(2, '0')}`;
    }

    const stoppageMatch = displayClock.match(/^(\d+)'?\+(\d+)'?$/);

    if (stoppageMatch) {
      return `${stoppageMatch[1]}+${stoppageMatch[2]}:00`;
    }

    const minuteMatch = displayClock.match(/^(\d+)'?$/);

    if (minuteMatch) {
      return `${minuteMatch[1]}:00`;
    }

    return displayClock;
  }

  const clockSeconds = Number(status?.clock ?? 0);

  if (!Number.isFinite(clockSeconds) || clockSeconds <= 0) {
    return '';
  }

  return `${Math.floor(clockSeconds / 60)}:${String(Math.floor(clockSeconds % 60)).padStart(2, '0')}`;
}

function normalizeSoccerEvent(
  event: EspnSoccerEvent,
  fallbackLeagueName: string,
): NormalizedGame | null {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors ?? [];
  const status = event.status ?? competition?.status;
  const awayCompetitor = competitors.find((competitor) => competitor.homeAway === 'away');
  const homeCompetitor = competitors.find((competitor) => competitor.homeAway === 'home');

  if (!awayCompetitor || !homeCompetitor || !event.date) {
    return null;
  }

  const eventId = Number(event.id);
  const gameState = normalizeSoccerGameState(status);
  const statusType = status?.type;
  const statusDetail =
    statusType?.shortDetail?.trim() ||
    statusType?.detail?.trim() ||
    statusType?.description?.trim();
  const period = status?.period ?? 0;
  const clockSeconds = Number(status?.clock ?? 0);
  const periodType = normalizeSoccerPeriodType(status);
  const displayClock = formatSoccerClock(status);

  return {
    id: Number.isFinite(eventId) ? eventId : hashString(event.uid ?? event.name ?? event.date),
    sport: 'soccer',
    leagueName: competition?.altGameNote ?? fallbackLeagueName,
    statusDetail,
    season: event.season?.year ?? new Date(event.date).getUTCFullYear(),
    gameType: event.season?.type ?? 2,
    gameState,
    gameDate: formatIsoDate(new Date(event.date)),
    startTimeUTC: event.date,
    awayTeam: normalizeSoccerTeam(awayCompetitor),
    homeTeam: normalizeSoccerTeam(homeCompetitor),
    clock:
      gameState === 'LIVE'
        ? {
            timeRemaining: displayClock,
            secondsRemaining: Number.isFinite(clockSeconds) ? clockSeconds : 0,
            running: true,
            inIntermission: periodType === 'HALFTIME',
          }
        : null,
    periodDescriptor: period
      ? {
          number: period,
          periodType,
          maxRegulationPeriods: 2,
        }
      : undefined,
  };
}

async function fetchSoccerGames(date: Date, env: Env): Promise<NormalizedGame[]> {
  const upstreamUrl = new URL(
    env.SOCCER_SCOREBOARD_URL?.trim() || ESPN_SOCCER_SCOREBOARD_URL,
  );
  upstreamUrl.searchParams.set('dates', formatEspnDate(date));

  let response: Response;

  try {
    response = await fetch(upstreamUrl.toString(), {
      headers: {
        Accept: 'application/json',
      },
      cf: {
        cacheEverything: true,
        cacheTtl: SOCCER_FRESH_SECONDS,
      },
    });
  } catch (error) {
    countRequest('upstream:soccer', 'network');
    throw error;
  }

  countRequest('upstream:soccer', getUpstreamOutcome(response.status));

  if (!response.ok) {
    throw new Error(`Soccer scoreboard failed with ${response.status}`);
  }

  const payload = (await response.json()) as EspnSoccerScoreboard;
  const fallbackLeagueName =
    payload.leagues?.[0]?.abbreviation || payload.leagues?.[0]?.name || 'Soccer';

  return (payload.events ?? [])
    .map((event) => normalizeSoccerEvent(event, fallbackLeagueName))
    .filter((game): game is NormalizedGame => Boolean(game));
}

// ESPN's all-leagues scoreboard is ~1 MB: parsing it takes about the whole
// 10 ms CPU budget of the free plan. So it is parsed at most once per
// SOCCER_FRESH_SECONDS per data centre, shared by every soccer route, and
// refreshed after the response is sent, never while a viewer waits.
const SOCCER_FRESH_SECONDS = 30;
const SOCCER_STALE_SECONDS = 15 * 60;
const SOCCER_CACHE_ORIGIN = 'https://soccer-games.internal';

function soccerCacheKey(date: Date, suffix = ''): Request {
  return new Request(`${SOCCER_CACHE_ORIGIN}/${formatEspnDate(date)}${suffix}`, { method: 'GET' });
}

/** Fetches and parses ESPN once, then stores the small normalized list. Returns it as JSON text. */
async function refreshSoccerGames(date: Date, env: Env): Promise<SoccerGamesJson> {
  const games = await fetchSoccerGames(date, env);
  const gamesJson = JSON.stringify(games);
  await caches.default.put(
    soccerCacheKey(date),
    new Response(gamesJson, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${SOCCER_STALE_SECONDS}`,
        'X-Fetched-At': String(Date.now()),
        'X-Game-Count': String(games.length),
      },
    }),
  );
  return { gamesJson, gameCount: games.length, stale: false };
}

interface SoccerGamesJson {
  gamesJson: string;
  gameCount: number;
  stale: boolean;
}

/** Normalized games for one ESPN date as JSON text, served from cache whenever possible. */
async function getSoccerGamesJson(
  date: Date,
  env: Env,
  ctx: ExecutionContext,
): Promise<SoccerGamesJson> {
  const cache = caches.default;
  const cached = await cache.match(soccerCacheKey(date));

  if (!cached) {
    return refreshSoccerGames(date, env);
  }

  const fetchedAt = Number(cached.headers.get('X-Fetched-At')) || 0;
  const gamesJson = await cached.text();
  const gameCount = Number(cached.headers.get('X-Game-Count')) || 0;

  if (Date.now() - fetchedAt < SOCCER_FRESH_SECONDS * 1000) {
    return { gamesJson, gameCount, stale: false };
  }

  // Old copy: answer with it now and refresh in the background, once.
  const lockKey = soccerCacheKey(date, '/refreshing');

  if (!(await cache.match(lockKey))) {
    await cache.put(
      lockKey,
      new Response('1', { headers: { 'Cache-Control': `public, max-age=${SOCCER_FRESH_SECONDS}` } }),
    );
    ctx.waitUntil(refreshSoccerGames(date, env).catch(() => undefined));
  }

  return { gamesJson, gameCount, stale: Date.now() - fetchedAt > SOCCER_FRESH_SECONDS * 4 * 1000 };
}

async function buildSoccerProxyResponse(
  env: Env,
  ctx: ExecutionContext,
  pathname: string,
): Promise<Response> {
  const date = parseScoreDate(pathname);
  const currentDate = formatIsoDate(date);
  const previousDate = formatIsoDate(addDays(date, -1));
  const nextDate = formatIsoDate(addDays(date, 1));
  let result: SoccerGamesJson;

  try {
    result = await getSoccerGamesJson(date, env, ctx);
  } catch {
    const headers = mergeProxyHeaders(new Response(), pathname);
    headers.set('Retry-After', String(SOCCER_FRESH_SECONDS));
    return new Response(JSON.stringify({ error: 'Soccer data temporarily unavailable' }), { status: 503, headers });
  }

  // The games list is spliced in as text so it is never parsed again per request.
  const { gamesJson, gameCount } = result;
  const body = pathname.startsWith('/soccer/schedule/')
    ? `{"previousStartDate":${JSON.stringify(previousDate)},"nextStartDate":${JSON.stringify(nextDate)},"gameWeek":[{"date":${JSON.stringify(currentDate)},"dayAbbrev":${JSON.stringify(
        new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(date),
      )},"numberOfGames":${gameCount},"games":${gamesJson}}]}`
    : `{"currentDate":${JSON.stringify(currentDate)},"prevDate":${JSON.stringify(previousDate)},"nextDate":${JSON.stringify(nextDate)},"games":${gamesJson}}`;
  const headers = mergeProxyHeaders(new Response(), pathname);
  headers.set('Content-Type', 'application/json');

  if (result.stale) {
    headers.set('X-Upstream-Stale', '1');
  }

  return new Response(body, { status: 200, headers });
}

// ---- Football (NFL, college, UFL) from ESPN ----

/**
 * Delay budget (live scores ~5-10 s behind ESPN for the NFL): ESPN response cached at the
 * edge for 3 s, normalized list fresh for the league's freshSeconds, browsers keep ours 2 s,
 * and live overlays poll every 3 s.
 */
const FOOTBALL_UPSTREAM_CACHE_SECONDS = 3;
const FOOTBALL_BROWSER_CACHE_SECONDS = 2;

function footballFreshSeconds(sport: FootballSport): number {
  return FOOTBALL_LEAGUES[sport].freshSeconds;
}
const FOOTBALL_STALE_SECONDS = 15 * 60;
const FOOTBALL_CACHE_ORIGIN = 'https://football-games.internal';

function footballCacheKey(sport: FootballSport, suffix = ''): Request {
  return new Request(`${FOOTBALL_CACHE_ORIGIN}/${sport}${suffix}`, { method: 'GET' });
}

function normalizeFootballTeam(
  competitor: NonNullable<NonNullable<EspnFootballEvent['competitions']>[number]['competitors']>[number] | undefined,
): NormalizedTeamRecord {
  const team = competitor?.team ?? {};
  const location = team.location?.trim() || '';
  const nickname = team.name?.trim() || team.shortDisplayName?.trim() || team.displayName?.trim() || 'TBD';
  const abbrev =
    team.abbreviation?.trim().toUpperCase() || nickname.slice(0, 3).toUpperCase();
  const rawId = Number(team.id);
  const logo = team.logo || team.logos?.find((candidate) => candidate.href)?.href;
  const record = competitor?.records?.find((entry) => entry.type === 'total')?.summary?.trim();
  const rank = competitor?.curatedRank?.current;

  return {
    id: Number.isFinite(rawId) ? rawId : hashString(`${location} ${nickname}`),
    abbrev,
    score: Number(competitor?.score ?? 0) || 0,
    commonName: { default: nickname },
    // College polls: "#5 Ohio State".
    placeName: { default: `${rank && rank <= 25 ? `#${rank} ` : ''}${location || nickname}` },
    logo,
    darkLogo: team.logoDark || logo,
    record: record || undefined,
  };
}

function normalizeFootballEvent(event: EspnFootballEvent, sport: FootballSport): NormalizedGame | null {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors ?? [];
  const status = event.status ?? competition?.status;
  const awayCompetitor = competitors.find((competitor) => competitor.homeAway === 'away');
  const homeCompetitor = competitors.find((competitor) => competitor.homeAway === 'home');

  if (!awayCompetitor || !homeCompetitor || !event.date) {
    return null;
  }

  const eventId = Number(event.id);
  const gameState = normalizeSoccerGameState(status);
  const statusName = status?.type?.name ?? '';
  const period = status?.period ?? 0;
  const clockSeconds = Number(status?.clock ?? 0);
  // Halftime and the breaks between quarters.
  const inBreak = statusName === 'STATUS_HALFTIME' || statusName === 'STATUS_END_PERIOD';
  const situation = competition?.situation;
  const possessionId = situation?.possession;
  const possession =
    possessionId && possessionId === awayCompetitor.team?.id
      ? 'away'
      : possessionId && possessionId === homeCompetitor.team?.id
        ? 'home'
        : undefined;
  const downDistance = situation?.downDistanceText?.trim() || situation?.shortDownDistanceText?.trim();
  const tvBroadcasts = (competition?.broadcasts ?? []).flatMap((broadcast) =>
    (broadcast.names ?? []).map((network) => ({
      market: broadcast.market === 'national' ? 'N' : broadcast.market ?? '',
      network,
    })),
  );
  const seasonType = event.season?.type ?? 2;

  return {
    id: Number.isFinite(eventId) ? eventId : hashString(event.name ?? event.date),
    sport,
    // Bowl games carry their name ("Rose Bowl"); other games show the league.
    leagueName: competition?.notes?.[0]?.headline?.trim() || FOOTBALL_LEAGUES[sport].label,
    // Upcoming games: ESPN's "12/15 - 5:30 PM EST" is US Eastern; the overlay shows the viewer's own time instead.
    statusDetail:
      gameState === 'PRE'
        ? undefined
        : status?.type?.shortDetail?.trim() || status?.type?.detail?.trim() || status?.type?.description?.trim(),
    season: event.season?.year ?? new Date(event.date).getUTCFullYear(),
    // ESPN: 1 preseason, 2 regular season, 3 postseason (the app treats 3 as playoffs).
    gameType: seasonType === 3 ? 3 : seasonType === 1 ? 1 : 2,
    gameState,
    gameDate: formatIsoDate(new Date(event.date)),
    startTimeUTC: event.date,
    awayTeam: normalizeFootballTeam(awayCompetitor),
    homeTeam: normalizeFootballTeam(homeCompetitor),
    clock:
      gameState === 'LIVE'
        ? {
            timeRemaining: inBreak && statusName === 'STATUS_HALFTIME' ? '' : status?.displayClock?.trim() ?? '',
            secondsRemaining: Number.isFinite(clockSeconds) ? clockSeconds : 0,
            // ESPN doesn't say whether the clock runs; football clocks stop often, so never tick it locally.
            running: false,
            inIntermission: inBreak,
          }
        : null,
    periodDescriptor: period
      ? { number: period, periodType: period > 4 ? 'OT' : 'REG', maxRegulationPeriods: 4 }
      : undefined,
    tvBroadcasts: tvBroadcasts.length ? tvBroadcasts : undefined,
    football:
      gameState === 'LIVE' && !inBreak && (possession || downDistance)
        ? { possession, downDistance: downDistance || undefined, redZone: Boolean(situation?.isRedZone) }
        : undefined,
  };
}

async function refreshFootballGames(sport: FootballSport): Promise<SoccerGamesJson> {
  let response: Response;

  try {
    response = await fetch(footballScoreboardUrl(sport), {
      headers: { Accept: 'application/json' },
      cf: { cacheEverything: true, cacheTtl: FOOTBALL_UPSTREAM_CACHE_SECONDS },
    });
  } catch (error) {
    countRequest('upstream:football', 'network');
    throw error;
  }

  countRequest('upstream:football', getUpstreamOutcome(response.status));

  if (!response.ok) {
    throw new Error(`Football scoreboard (${sport}) failed with ${response.status}`);
  }

  const payload = (await response.json()) as EspnFootballScoreboard;
  const games = (payload.events ?? [])
    .map((event) => normalizeFootballEvent(event, sport))
    .filter((game): game is NormalizedGame => Boolean(game))
    .sort((a, b) => a.startTimeUTC.localeCompare(b.startTimeUTC));
  const gamesJson = JSON.stringify(games);
  await caches.default.put(
    footballCacheKey(sport),
    new Response(gamesJson, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${FOOTBALL_STALE_SECONDS}`,
        'X-Fetched-At': String(Date.now()),
        'X-Game-Count': String(games.length),
      },
    }),
  );
  return { gamesJson, gameCount: games.length, stale: false };
}

/** Same caching as soccer: ESPN is parsed at most once per league's freshSeconds per data centre. */
async function getFootballGamesJson(sport: FootballSport, ctx: ExecutionContext): Promise<SoccerGamesJson> {
  const cache = caches.default;
  const cached = await cache.match(footballCacheKey(sport));

  if (!cached) {
    return refreshFootballGames(sport);
  }

  const fetchedAt = Number(cached.headers.get('X-Fetched-At')) || 0;
  const gamesJson = await cached.text();
  const gameCount = Number(cached.headers.get('X-Game-Count')) || 0;

  const freshSeconds = footballFreshSeconds(sport);

  if (Date.now() - fetchedAt < freshSeconds * 1000) {
    return { gamesJson, gameCount, stale: false };
  }

  const lockKey = footballCacheKey(sport, '/refreshing');

  if (!(await cache.match(lockKey))) {
    await cache.put(
      lockKey,
      new Response('1', { headers: { 'Cache-Control': `public, max-age=${freshSeconds}` } }),
    );
    ctx.waitUntil(refreshFootballGames(sport).catch(() => undefined));
  }

  return { gamesJson, gameCount, stale: Date.now() - fetchedAt > Math.max(30, freshSeconds * 4) * 1000 };
}

/**
 * /<league>/score/<any> and /<league>/schedule/<any>: both answer with the league's current
 * week (football is weekly), so the overlay sees Sunday's game all week. No prevDate is sent:
 * the week already holds this week's finals.
 */
async function buildFootballProxyResponse(
  ctx: ExecutionContext,
  pathname: string,
  sport: FootballSport,
  isSchedule: boolean,
): Promise<Response> {
  let result: SoccerGamesJson;

  try {
    result = await getFootballGamesJson(sport, ctx);
  } catch {
    const headers = mergeProxyHeaders(new Response(), pathname);
    headers.set('Retry-After', String(footballFreshSeconds(sport)));
    return new Response(JSON.stringify({ error: 'Football data temporarily unavailable' }), { status: 503, headers });
  }

  const today = new Date();
  const currentDate = formatIsoDate(today);
  const { gamesJson, gameCount } = result;
  const body = isSchedule
    ? `{"gameWeek":[{"date":${JSON.stringify(currentDate)},"dayAbbrev":${JSON.stringify(
        new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(today),
      )},"numberOfGames":${gameCount},"games":${gamesJson}}]}`
    : `{"currentDate":${JSON.stringify(currentDate)},"games":${gamesJson}}`;
  const headers = mergeProxyHeaders(new Response(), pathname);
  headers.set('Content-Type', 'application/json');
  headers.set('Cache-Control', `public, max-age=${FOOTBALL_BROWSER_CACHE_SECONDS}`);

  if (result.stale) {
    headers.set('X-Upstream-Stale', '1');
  }

  return new Response(body, { status: 200, headers });
}

function parseCookies(request: Request): Record<string, string> {
  const cookieHeader = request.headers.get('Cookie');

  if (!cookieHeader) {
    return {};
  }

  return Object.fromEntries(
    cookieHeader
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const separatorIndex = part.indexOf('=');

        if (separatorIndex === -1) {
          return [part, ''];
        }

        return [
          part.slice(0, separatorIndex),
          decodeURIComponent(part.slice(separatorIndex + 1)),
        ];
      }),
  );
}

function buildCookie(
  name: string,
  value: string,
  maxAgeSeconds: number,
): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=None',
    `Max-Age=${maxAgeSeconds}`,
  ].join('; ');
}

function clearCookie(name: string): string {
  return [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=None',
    'Max-Age=0',
  ].join('; ');
}

function encodeBase64Url(value: string): string {
  const encoded = btoa(value);
  return encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4;
  const padded =
    padding === 0 ? normalized : normalized.padEnd(normalized.length + (4 - padding), '=');
  return atob(padded);
}

async function signValue(value: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    {
      name: 'HMAC',
      hash: 'SHA-256',
    },
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  const bytes = new Uint8Array(signature);
  const raw = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
  return encodeBase64Url(raw);
}

async function createSignedToken(
  payload: Record<string, unknown>,
  secret: string,
): Promise<string> {
  const payloadString = JSON.stringify(payload);
  const encodedPayload = encodeBase64Url(payloadString);
  const signature = await signValue(encodedPayload, secret);
  return `${encodedPayload}.${signature}`;
}

async function verifySignedToken<T>(
  token: string,
  secret: string,
): Promise<T | null> {
  const [encodedPayload, signature] = token.split('.');

  if (!encodedPayload || !signature) {
    return null;
  }

  const expectedSignature = await signValue(encodedPayload, secret);

  if (expectedSignature !== signature) {
    return null;
  }

  try {
    return JSON.parse(decodeBase64Url(encodedPayload)) as T;
  } catch {
    return null;
  }
}

function sanitizeReturnTo(
  request: Request,
  env: Env,
  candidate: string | null | undefined,
): string {
  const fallback =
    env.TWITCH_SUCCESS_REDIRECT_URL?.trim() ||
    env.TWITCH_ALLOWED_ORIGIN?.trim() ||
    new URL(request.url).origin;

  if (!candidate) {
    return fallback;
  }

  try {
    const url = new URL(candidate, fallback);
    const allowedOrigin = env.TWITCH_ALLOWED_ORIGIN?.trim();

    if (allowedOrigin && url.origin !== new URL(allowedOrigin).origin) {
      return fallback;
    }

    if (!['http:', 'https:'].includes(url.protocol)) {
      return fallback;
    }

    return url.toString();
  } catch {
    return fallback;
  }
}

async function createOAuthStatePayload(
  request: Request,
  env: Env,
  returnTo: string | null,
): Promise<OAuthStatePayload> {
  return {
    nonce: crypto.randomUUID(),
    returnTo: sanitizeReturnTo(request, env, returnTo),
  };
}

function getMissingTwitchConfig(env: Env): string[] {
  const missing: string[] = [];

  if (!env.TWITCH_CLIENT_ID) {
    missing.push('TWITCH_CLIENT_ID');
  }

  if (!env.TWITCH_CLIENT_SECRET) {
    missing.push('TWITCH_CLIENT_SECRET');
  }

  if (!env.TWITCH_REDIRECT_URI) {
    missing.push('TWITCH_REDIRECT_URI');
  }

  if (!env.TWITCH_SESSION_SECRET) {
    missing.push('TWITCH_SESSION_SECRET');
  }

  if (!env.TWITCH_BROADCASTER_ID) {
    missing.push('TWITCH_BROADCASTER_ID');
  }

  return missing;
}

/** Whether the signed-in viewer follows the gate's channel (needs the user:read:follows scope). */
async function checkTwitchFollow(
  accessToken: string,
  clientId: string,
  userId: string,
  broadcasterId: string,
): Promise<boolean> {
  const url = new URL(TWITCH_FOLLOWED_CHANNELS_URL);
  url.searchParams.set('user_id', userId);
  url.searchParams.set('broadcaster_id', broadcasterId);

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Client-Id': clientId,
    },
  });

  if (!response.ok) {
    throw new Error(`Twitch follower check failed with ${response.status}`);
  }

  const payload = (await response.json()) as TwitchFollowedChannelsResponse;

  return Array.isArray(payload.data) && payload.data.length > 0;
}

async function exchangeCodeForToken(
  code: string,
  env: Env,
): Promise<TwitchTokenResponse> {
  const body = new URLSearchParams({
    client_id: env.TWITCH_CLIENT_ID!,
    client_secret: env.TWITCH_CLIENT_SECRET!,
    code,
    grant_type: 'authorization_code',
    redirect_uri: env.TWITCH_REDIRECT_URI!,
  });

  const response = await fetch(TWITCH_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });

  if (!response.ok) {
    throw new Error(`Twitch token exchange failed with ${response.status}`);
  }

  return response.json() as Promise<TwitchTokenResponse>;
}

async function validateTwitchToken(
  accessToken: string,
): Promise<TwitchValidationResponse> {
  const response = await fetch(TWITCH_VALIDATE_URL, {
    headers: {
      Authorization: `OAuth ${accessToken}`,
    },
  });

  if (!response.ok) {
    throw new Error(`Twitch token validation failed with ${response.status}`);
  }

  return response.json() as Promise<TwitchValidationResponse>;
}

async function getSessionFromRequest(
  request: Request,
  env: Env,
): Promise<TwitchGateSession | null> {
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE_NAME];

  if (!token || !env.TWITCH_SESSION_SECRET) {
    return null;
  }

  const session = await verifySignedToken<TwitchGateSession>(
    token,
    env.TWITCH_SESSION_SECRET,
  );

  if (!session) {
    return null;
  }

  if (session.exp <= Date.now()) {
    return null;
  }

  return session;
}

async function createOverlayGrant(
  session: TwitchGateSession,
  secret: string,
): Promise<string> {
  const grant = {
    entitled: session.entitled,
    exp: session.exp,
    sub: session.sub,
  } satisfies TwitchGateGrant;

  return createSignedToken(grant, secret);
}

async function handleAnalyticsEvent(
  request: Request,
  env: Env,
): Promise<Response> {
  const headers = buildAnalyticsCorsHeaders();
  const analyticsDb = getAnalyticsDb(env);

  if (request.method !== 'POST') {
    return new Response('Method not allowed', {
      status: 405,
      headers,
    });
  }

  if (!analyticsDb) {
    return jsonResponse(
      {
        enabled: false,
        stored: false,
      },
      headers,
      202,
    );
  }

  let payload: unknown;

  try {
    payload = await request.json();
  } catch {
    return jsonResponse(
      {
        error: 'Invalid analytics payload.',
      },
      headers,
      400,
    );
  }

  const analyticsEvent = parseAnalyticsEventRecord(payload, request);

  if (!analyticsEvent) {
    return jsonResponse(
      {
        error: 'Invalid analytics event.',
      },
      headers,
      400,
    );
  }

  try {
    const analyticsColumns = await ensureAnalyticsSettingColumns(
      analyticsDb,
      await getAnalyticsTableColumns(analyticsDb),
    );
    const insertColumns = [
      'recorded_at',
      'event_type',
      'install_id',
      'pathname',
      'app_version',
      'build_number',
      'mode',
      'style',
      'layout',
      'refresh_seconds',
      'playoffs_only',
      'show_clock',
      'team_count',
      'teams_key',
      'has_unlock',
    ];
    const insertBindings: unknown[] = [
      analyticsEvent.recordedAt,
      analyticsEvent.eventType,
      analyticsEvent.installId,
      analyticsEvent.pathname,
      analyticsEvent.appVersion,
      analyticsEvent.buildNumber,
      analyticsEvent.mode,
      analyticsEvent.style,
      analyticsEvent.layout,
      analyticsEvent.refreshSeconds,
      analyticsEvent.playoffsOnly,
      analyticsEvent.showClock,
      analyticsEvent.teamCount,
      analyticsEvent.teamsKey,
      analyticsEvent.hasUnlock,
    ];

    if (hasAnalyticsColumn(analyticsColumns, 'country')) {
      insertColumns.push('country');
      insertBindings.push(analyticsEvent.country);
    }

    if (hasAnalyticsColumn(analyticsColumns, 'region')) {
      insertColumns.push('region');
      insertBindings.push(analyticsEvent.region);
    }

    if (hasAnalyticsColumn(analyticsColumns, 'city')) {
      insertColumns.push('city');
      insertBindings.push(analyticsEvent.city);
    }

    if (hasAnalyticsColumn(analyticsColumns, 'timezone')) {
      insertColumns.push('timezone');
      insertBindings.push(analyticsEvent.timezone);
    }

    if (hasAnalyticsColumn(analyticsColumns, 'as_organization')) {
      insertColumns.push('as_organization');
      insertBindings.push(analyticsEvent.asOrganization);
    }

    if (hasAnalyticsColumn(analyticsColumns, 'browser_family')) {
      insertColumns.push('browser_family');
      insertBindings.push(analyticsEvent.browserFamily);
    }

    if (hasAnalyticsColumn(analyticsColumns, 'platform')) {
      insertColumns.push('platform');
      insertBindings.push(analyticsEvent.platform);
    }

    insertColumns.push('sport', 'goal_animation', 'muted', 'page_url', 'network_key');
    insertBindings.push(
      analyticsEvent.sport,
      analyticsEvent.goalAnimation,
      analyticsEvent.muted,
      analyticsEvent.pageUrl,
      await getNetworkKey(request, env, analyticsEvent.recordedAt),
    );

    const placeholders = insertColumns.map(() => '?').join(', ');

    await analyticsDb
      .prepare(
        `
          INSERT INTO analytics_events (
            ${insertColumns.join(', ')}
          )
          VALUES (${placeholders})
        `,
      )
      .bind(...insertBindings)
      .run();
  } catch {
    return jsonResponse(
      {
        error: 'Analytics storage failed.',
      },
      headers,
      500,
    );
  }

  return jsonResponse(
    {
      enabled: true,
      stored: true,
    },
    headers,
    202,
  );
}

// ---------------------------------------------------------------------------
// Overlay presence: live (concurrent) overlay instances via heartbeats.
// ---------------------------------------------------------------------------

const OVERLAY_PRESENCE_KINDS = new Set(['game-score', 'scoreboard', 'globe']);
// Overlays heartbeat every 60s; a row is "live" if seen within this window.
const OVERLAY_PRESENCE_LIVE_MS = 150_000;
// Rows older than this are deleted opportunistically.
const OVERLAY_PRESENCE_PRUNE_MS = 3_600_000;
let overlayPresenceSchemaReady = false;

async function ensureOverlayPresenceSchema(db: D1Database): Promise<void> {
  if (overlayPresenceSchemaReady) {
    return;
  }

  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS overlay_presence (
        instance_id TEXT PRIMARY KEY NOT NULL,
        overlay TEXT NOT NULL,
        owner_key TEXT NOT NULL,
        channel TEXT,
        install_id TEXT,
        started_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_overlay_presence_last_seen
        ON overlay_presence(last_seen)
    `),
  ]);

  // Columns added after the table first shipped: errors the overlay reported.
  const columns = await db.prepare('PRAGMA table_info(overlay_presence)').all<{ name: string }>();
  const existing = new Set((columns.results ?? []).map((column) => column.name));
  const additions = [
    ['issue_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['last_issue', 'TEXT'],
    ['last_issue_at', 'INTEGER'],
    // Where the overlay runs, for the admin Users table (debugging).
    ['country', 'TEXT'],
    ['region', 'TEXT'],
    ['city', 'TEXT'],
    ['platform', 'TEXT'],
    ['browser', 'TEXT'],
    // The overlay's own URL, for opening a streamer's exact setup.
    ['page_url', 'TEXT'],
    // The build the overlay runs (it updates itself after deploys).
    ['app_version', 'TEXT'],
    ['build_number', 'TEXT'],
    // Hashed network block, for grouping installs in the admin Users table.
    ['network_key', 'TEXT'],
  ].filter(([name]) => !existing.has(name));

  for (const [name, definition] of additions) {
    try {
      await db.prepare(`ALTER TABLE overlay_presence ADD COLUMN ${name} ${definition}`).run();
    } catch {
      // Another isolate added it first.
    }
  }

  overlayPresenceSchemaReady = true;
}

const OVERLAY_ISSUE_KIND_PATTERN = /^[a-z0-9][a-z0-9:-]{0,39}$/;

/** Reads `{ "score:429": 3, "chat-reconnect": 1 }` from a heartbeat, largest first. */
function parseOverlayIssues(value: unknown): Array<[string, number]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return [];
  }

  return Object.entries(value as Record<string, unknown>)
    .filter(
      (entry): entry is [string, number] =>
        OVERLAY_ISSUE_KIND_PATTERN.test(entry[0]) &&
        typeof entry[1] === 'number' &&
        Number.isFinite(entry[1]) &&
        entry[1] >= 1,
    )
    .map(([kind, count]): [string, number] => [kind, Math.min(1000, Math.floor(count))])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20);
}

function getPresenceId(value: unknown, maxLength = 100): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim();

  if (!normalized || normalized.length > maxLength || !/^[A-Za-z0-9_.:-]+$/.test(normalized)) {
    return null;
  }

  return normalized;
}

async function handleOverlayHeartbeat(
  request: Request,
  env: Env,
): Promise<Response> {
  const headers = buildAnalyticsCorsHeaders();
  const db = getAnalyticsDb(env);

  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers });
  }

  if (!db) {
    return jsonResponse({ enabled: false, stored: false }, headers, 202);
  }

  let payload: Record<string, unknown>;

  try {
    // sendBeacon posts text/plain, so parse the body manually.
    const parsed: unknown = JSON.parse(await request.text());

    if (!parsed || typeof parsed !== 'object') {
      throw new Error('invalid');
    }

    payload = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid heartbeat payload.' }, headers, 400);
  }

  const instanceId = getPresenceId(payload.instanceId);
  const overlay = typeof payload.overlay === 'string' && OVERLAY_PRESENCE_KINDS.has(payload.overlay)
    ? payload.overlay
    : null;

  if (!instanceId || !overlay) {
    return jsonResponse({ error: 'Invalid heartbeat.' }, headers, 400);
  }

  const installId = getPresenceId(payload.installId);
  const channelRaw = typeof payload.channel === 'string' ? payload.channel.trim().toLowerCase() : '';
  const channel = /^[a-z0-9_]{1,25}$/.test(channelRaw) ? channelRaw : null;
  const profileId = getPresenceId(payload.profileId);
  const ownerKey = channel
    ? `channel:${channel}`
    : profileId
      ? `profile:${profileId}`
      : installId
        ? `install:${installId}`
        : `instance:${instanceId}`;
  const now = Date.now();
  const requestCf = getRequestCfProperties(request);
  const userAgent = request.headers.get('User-Agent') ?? '';
  const place = {
    country: normalizeAnalyticsDimension(requestCf?.country, 'Unknown country', 32),
    region: normalizeAnalyticsDimension(requestCf?.region, 'Unknown region', 80),
    city: normalizeAnalyticsDimension(requestCf?.city, 'Unknown city', 80),
    platform: inferPlatform(userAgent),
    browser: inferBrowserFamily(userAgent),
  };
  const issues = parseOverlayIssues(payload.issues);
  const issueTotal = issues.reduce((sum, [, count]) => sum + count, 0);
  const lastIssue =
    typeof payload.lastIssue === 'string' && OVERLAY_ISSUE_KIND_PATTERN.test(payload.lastIssue)
      ? payload.lastIssue
      : issues[0]?.[0] ?? null;

  try {
    await ensureOverlayPresenceSchema(db);

    if (issueTotal > 0) {
      await ensureOpsSchema(db);
      const bucket = Math.floor(now / 60_000) * 60_000;
      await db.batch([
        ...issues.map(([kind, count]) =>
          db
            .prepare(
              `
                INSERT INTO client_issue_stats (bucket, overlay, kind, count) VALUES (?, ?, ?, ?)
                ON CONFLICT(bucket, overlay, kind) DO UPDATE SET count = count + excluded.count
              `,
            )
            .bind(bucket, overlay, kind, count),
        ),
      ]);
    }

    if (payload.ended === true) {
      await db
        .prepare('DELETE FROM overlay_presence WHERE instance_id = ?')
        .bind(instanceId)
        .run();
    } else {
      await db
        .prepare(
          `
            INSERT INTO overlay_presence (
              instance_id, overlay, owner_key, channel, install_id, started_at, last_seen,
              issue_count, last_issue, last_issue_at, country, region, city, platform, browser, page_url,
              app_version, build_number, network_key
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(instance_id) DO UPDATE SET
              overlay = excluded.overlay,
              owner_key = excluded.owner_key,
              channel = excluded.channel,
              install_id = excluded.install_id,
              last_seen = excluded.last_seen,
              issue_count = overlay_presence.issue_count + excluded.issue_count,
              last_issue = COALESCE(excluded.last_issue, overlay_presence.last_issue),
              last_issue_at = COALESCE(excluded.last_issue_at, overlay_presence.last_issue_at),
              country = excluded.country,
              region = excluded.region,
              city = excluded.city,
              platform = excluded.platform,
              browser = excluded.browser,
              page_url = COALESCE(excluded.page_url, overlay_presence.page_url),
              app_version = COALESCE(excluded.app_version, overlay_presence.app_version),
              build_number = COALESCE(excluded.build_number, overlay_presence.build_number),
              network_key = COALESCE(excluded.network_key, overlay_presence.network_key)
          `,
        )
        .bind(
          instanceId,
          overlay,
          ownerKey,
          channel,
          installId,
          now,
          now,
          issueTotal,
          issueTotal > 0 ? lastIssue : null,
          issueTotal > 0 ? now : null,
          place.country,
          place.region,
          place.city,
          place.platform,
          place.browser,
          normalizePageUrl(payload.url),
          getOptionalString(payload.appVersion, null, 32),
          getOptionalString(payload.buildNumber, null, 32),
          await getNetworkKey(request, env, now),
        )
        .run();
    }

    // Prune stale rows roughly once every 50 heartbeats.
    if (Math.random() < 0.02) {
      await db
        .prepare('DELETE FROM overlay_presence WHERE last_seen < ?')
        .bind(now - OVERLAY_PRESENCE_PRUNE_MS)
        .run();
    }
  } catch {
    return jsonResponse({ error: 'Heartbeat failed.' }, headers, 500);
  }

  return jsonResponse({ enabled: true, stored: true }, headers, 202);
}

interface LiveOverlaySummary {
  overlays: number;
  owners: number;
  byOverlay: Array<{ overlay: string; overlays: number; owners: number }>;
  channels: Array<{ channel: string; overlay: string; since: number }>;
  windowSeconds: number;
}

function getAdminTwitchLogins(env: Env): Set<string> {
  return new Set(
    (env.ADMIN_TWITCH_LOGINS ?? '')
      .split(',')
      .map((login) => login.trim().toLowerCase())
      .filter(Boolean),
  );
}

type AnalyticsAccess =
  | { ok: true; via: 'token' | 'twitch'; login?: string }
  | { ok: false; status: number; error: string };

/**
 * The analytics summary accepts either the ANALYTICS_READ_TOKEN secret or a
 * browser Twitch token (from "Connect with Twitch") whose login is listed in
 * ADMIN_TWITCH_LOGINS.
 */
async function getAnalyticsAccess(request: Request, env: Env): Promise<AnalyticsAccess> {
  const bearer = getBearerToken(request);

  if (!bearer) {
    return { ok: false, status: 401, error: 'Connect with Twitch to view analytics.' };
  }

  const configuredReadToken = env.ANALYTICS_READ_TOKEN?.trim();

  if (configuredReadToken && bearer === configuredReadToken) {
    return { ok: true, via: 'token' };
  }

  const adminLogins = getAdminTwitchLogins(env);

  if (!adminLogins.size) {
    return {
      ok: false,
      status: configuredReadToken ? 401 : 503,
      error: configuredReadToken ? 'Unauthorized.' : 'No admin Twitch accounts are configured.',
    };
  }

  try {
    const identity = await sharedTwitchIdentity(request, env);

    if (!adminLogins.has(identity.login)) {
      return {
        ok: false,
        status: 403,
        error: `The Twitch account ${identity.login} is not an admin.`,
      };
    }

    return { ok: true, via: 'twitch', login: identity.login };
  } catch (error) {
    const status = (error as { status?: number }).status ?? 401;
    return {
      ok: false,
      status: status === 502 ? 502 : 401,
      error: status === 502 ? 'Twitch is temporarily unavailable.' : 'Twitch sign-in expired. Please connect again.',
    };
  }
}

// ---------------------------------------------------------------------------
// Ops dashboard: per-minute concurrency samples and periodic health checks,
// written by the cron trigger (see [triggers] in wrangler.toml).
// ---------------------------------------------------------------------------

const CONCURRENCY_RETENTION_MS = 35 * 86_400_000;
const HEALTH_RETENTION_MS = 14 * 86_400_000;
const HEALTH_CHECK_EVERY_MINUTES = 5;
const HEALTH_CHECK_TIMEOUT_MS = 8_000;
const HEALTH_LATEST_LOOKBACK_MS = 24 * 3_600_000;
// The daily row is rebuilt from minute samples; every minute cost ~1M rows read a day.
const TREND_REBUILD_EVERY_MINUTES = 15;
let opsSchemaReady = false;

async function ensureOpsSchema(db: D1Database): Promise<void> {
  await ensureOverlayPresenceSchema(db);

  if (opsSchemaReady) {
    return;
  }

  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS overlay_daily_stats (
        day TEXT PRIMARY KEY NOT NULL,
        day_start INTEGER NOT NULL,
        peak_overlays INTEGER NOT NULL,
        peak_owners INTEGER NOT NULL,
        avg_overlays REAL NOT NULL,
        avg_owners REAL NOT NULL,
        samples INTEGER NOT NULL,
        unique_owners INTEGER
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS overlay_daily_owners (
        day TEXT NOT NULL,
        owner_key TEXT NOT NULL,
        PRIMARY KEY (day, owner_key)
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS overlay_concurrency_samples (
        overlay TEXT NOT NULL,
        bucket INTEGER NOT NULL,
        overlays INTEGER NOT NULL,
        owners INTEGER NOT NULL,
        PRIMARY KEY (overlay, bucket)
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS health_checks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        check_name TEXT NOT NULL,
        checked_at INTEGER NOT NULL,
        ok INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL,
        status_code INTEGER,
        detail TEXT
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_health_checks_name_time
        ON health_checks(check_name, checked_at)
    `),
    // Time-window reads (dashboard, alerts) search this instead of scanning every check.
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_health_checks_time
        ON health_checks(checked_at)
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS request_stats (
        bucket INTEGER NOT NULL,
        route TEXT NOT NULL,
        outcome TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (bucket, route, outcome)
      )
    `),
    // request_stats summed per hour and per day, so the dashboard reads a few hundred rows instead of every minute.
    db.prepare(`
      CREATE TABLE IF NOT EXISTS request_stats_rollup (
        size INTEGER NOT NULL,
        bucket INTEGER NOT NULL,
        route TEXT NOT NULL,
        outcome TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (size, bucket, route, outcome)
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS client_issue_stats (
        bucket INTEGER NOT NULL,
        overlay TEXT NOT NULL,
        kind TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (bucket, overlay, kind)
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS ops_state (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `),
  ]);
  opsSchemaReady = true;
}

// ---------------------------------------------------------------------------
// Request outcomes: counted in memory per isolate, flushed to D1 about every
// 30s as one upsert per (minute, route, outcome). Counts are approximate: an
// isolate that is evicted before flushing loses its last few seconds.
// ---------------------------------------------------------------------------

type RequestOutcome = 'ok' | '4xx' | '429' | '5xx' | 'stale' | 'network';
const REQUEST_FLUSH_EVERY_MS = 30_000;
const requestCounters = new Map<string, number>();
let lastRequestFlushAt = 0;

function getRouteGroup(pathname: string): string {
  if (pathname.startsWith('/auth/twitch/')) return 'auth';
  if (pathname.startsWith('/api/twitch/')) return 'twitch';
  if (pathname.startsWith('/api/dancefloor/')) return 'dancefloor';
  if (pathname === '/api/analytics/heartbeat') return 'heartbeat';
  if (pathname === '/api/analytics/events') return 'events';
  if (pathname.startsWith('/api/analytics/')) return 'admin';
  if (pathname.startsWith('/api/me/') || pathname.startsWith('/api/game-score-profiles/')) return 'profiles';
  if (pathname.startsWith('/api/globe/profiles/')) return 'globe-profile';
  if (pathname.startsWith('/api/globe/')) return 'globe';
  if (pathname.startsWith('/api/soccer/')) return 'soccer';
  if (/^\/api\/(?:nfl|ncaaf|ufl)\//.test(pathname)) return 'football';
  if (/^\/api\/(?:nhl\/)?(?:score|schedule)\//.test(pathname)) return 'nhl';
  return 'other';
}

function getResponseOutcome(response: Response): RequestOutcome {
  if (response.headers.get('X-Upstream-Stale') === '1') return 'stale';
  if (response.status === 429) return '429';
  if (response.status >= 500) return '5xx';
  if (response.status >= 400) return '4xx';
  return 'ok';
}

function getUpstreamOutcome(status: number | null): RequestOutcome {
  if (status === null) return 'network';
  if (status === 429) return '429';
  if (status >= 500) return '5xx';
  if (status >= 400) return '4xx';
  return 'ok';
}

function countRequest(route: string, outcome: RequestOutcome, now = Date.now()): void {
  const key = `${Math.floor(now / 60_000) * 60_000}|${route}|${outcome}`;
  requestCounters.set(key, (requestCounters.get(key) ?? 0) + 1);

  if (!lastRequestFlushAt) {
    lastRequestFlushAt = now;
  }
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const REQUEST_ROLLUP_SIZES = [HOUR_MS, DAY_MS];
const REQUEST_ROLLUP_RETENTION_MS: Record<number, number> = { [HOUR_MS]: CONCURRENCY_RETENTION_MS, [DAY_MS]: 400 * DAY_MS };

async function flushRequestCounters(env: Env): Promise<void> {
  const db = getAnalyticsDb(env);

  if (!db || !requestCounters.size) {
    return;
  }

  const entries = [...requestCounters.entries()];
  requestCounters.clear();
  lastRequestFlushAt = Date.now();

  try {
    await ensureOpsSchema(db);
    const statement = db.prepare(`
      INSERT INTO request_stats (bucket, route, outcome, count) VALUES (?, ?, ?, ?)
      ON CONFLICT(bucket, route, outcome) DO UPDATE SET count = count + excluded.count
    `);
    const rollup = db.prepare(`
      INSERT INTO request_stats_rollup (size, bucket, route, outcome, count) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(size, bucket, route, outcome) DO UPDATE SET count = count + excluded.count
    `);

    for (let index = 0; index < entries.length; index += 20) {
      await db.batch(
        entries.slice(index, index + 20).flatMap(([key, count]) => {
          const [bucketText, route, outcome] = key.split('|');
          const bucket = Number(bucketText);
          return [
            statement.bind(bucket, route, outcome, count),
            ...REQUEST_ROLLUP_SIZES.map((size) =>
              rollup.bind(size, Math.floor(bucket / size) * size, route, outcome, count),
            ),
          ];
        }),
      );
    }
  } catch {
    // Dropped on purpose: retrying would let a broken DB grow memory forever.
  }
}

function maybeFlushRequestCounters(env: Env, ctx: ExecutionContext): void {
  if (
    requestCounters.size &&
    (Date.now() - lastRequestFlushAt >= REQUEST_FLUSH_EVERY_MS || requestCounters.size > 200)
  ) {
    lastRequestFlushAt = Date.now();
    ctx.waitUntil(flushRequestCounters(env));
  }
}

interface CronState {
  lastRunAt: number;
  ok: boolean;
  error: string | null;
  durationMs: number;
}

async function writeCronState(db: D1Database, state: CronState): Promise<void> {
  try {
    await db
      .prepare(
        `
          INSERT INTO ops_state (key, value, updated_at) VALUES ('cron', ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        `,
      )
      .bind(JSON.stringify(state), state.lastRunAt)
      .run();
  } catch {
    // Nothing else to report it to.
  }
}

/** Saves how many overlays are live right now, one row per overlay kind plus 'all'. */
async function recordConcurrencySample(db: D1Database, now: number): Promise<void> {
  const bucket = Math.floor(now / 60_000) * 60_000;
  const cutoff = now - OVERLAY_PRESENCE_LIVE_MS;
  const [totals, perKind] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        'SELECT COUNT(*) AS overlays, COUNT(DISTINCT owner_key) AS owners FROM overlay_presence WHERE last_seen >= ?',
      )
      .bind(cutoff),
    db
      .prepare(
        `
          SELECT overlay, COUNT(*) AS overlays, COUNT(DISTINCT owner_key) AS owners
          FROM overlay_presence
          WHERE last_seen >= ?
          GROUP BY overlay
        `,
      )
      .bind(cutoff),
  ]);
  const byKind = new Map(
    (perKind.results ?? []).map((row) => [String(row.overlay), row]),
  );
  const rows: Array<[string, number, number]> = [
    ['all', getCount(totals.results?.[0]?.overlays), getCount(totals.results?.[0]?.owners)],
    ...[...OVERLAY_PRESENCE_KINDS].map((kind): [string, number, number] => [
      kind,
      getCount(byKind.get(kind)?.overlays),
      getCount(byKind.get(kind)?.owners),
    ]),
  ];

  await db.batch(
    rows.map(([overlay, overlays, owners]) =>
      db
        .prepare(
          'INSERT OR REPLACE INTO overlay_concurrency_samples (overlay, bucket, overlays, owners) VALUES (?, ?, ?, ?)',
        )
        .bind(overlay, bucket, overlays, owners),
    ),
  );
}

interface HealthProbeResult {
  ok: boolean;
  statusCode?: number;
  detail?: string;
}

async function probeUrl(
  url: string,
  isHealthy: (status: number) => boolean = (status) => status >= 200 && status < 300,
): Promise<HealthProbeResult> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'stream-tools-health-check' },
    signal: AbortSignal.timeout(HEALTH_CHECK_TIMEOUT_MS),
  });
  await response.body?.cancel();
  const ok = isHealthy(response.status);
  return { ok, statusCode: response.status, detail: ok ? undefined : `HTTP ${response.status}` };
}

/** Runs every health probe, stores the results, and returns them. */
async function runHealthChecks(env: Env, db: D1Database, now: number) {
  const probes: Array<[string, () => Promise<HealthProbeResult>]> = [
    [
      'database',
      async () => {
        await db.prepare('SELECT 1').first();
        return { ok: true };
      },
    ],
    ['nhl', () => probeUrl(`${NHL_API_BASE}/score/now`)],
    ['soccer', () => probeUrl(env.SOCCER_SCOREBOARD_URL?.trim() || ESPN_SOCCER_SCOREBOARD_URL)],
    ['football', () => probeUrl(footballScoreboardUrl('nfl'))],
    // Without a token Twitch answers 401: that still proves it is reachable.
    ['twitch', () => probeUrl(TWITCH_VALIDATE_URL, (status) => status < 500)],
  ];

  const results = await Promise.all(
    probes.map(async ([name, probe]) => {
      const startedAt = Date.now();
      let result: HealthProbeResult;

      try {
        result = await probe();
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        result = { ok: false, detail: timedOut ? 'Timed out' : 'Unreachable' };
      }

      return { name, latencyMs: Date.now() - startedAt, ...result };
    }),
  );

  await db.batch(
    results.map((result) =>
      db
        .prepare(
          'INSERT INTO health_checks (check_name, checked_at, ok, latency_ms, status_code, detail) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(
          result.name,
          now,
          result.ok ? 1 : 0,
          result.latencyMs,
          result.statusCode ?? null,
          result.detail ?? null,
        ),
    ),
  );

  return results;
}

async function pruneOpsData(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM overlay_presence WHERE last_seen < ?').bind(now - OVERLAY_PRESENCE_PRUNE_MS),
    db
      // The key is (overlay, bucket): name the overlays so the delete searches instead of scanning.
      .prepare(
        `DELETE FROM overlay_concurrency_samples WHERE overlay IN (${['all', ...OVERLAY_PRESENCE_KINDS]
          .map((kind) => `'${kind}'`)
          .join(', ')}) AND bucket < ?`,
      )
      .bind(now - CONCURRENCY_RETENTION_MS),
    db.prepare('DELETE FROM health_checks WHERE checked_at < ?').bind(now - HEALTH_RETENTION_MS),
    db.prepare('DELETE FROM request_stats WHERE bucket < ?').bind(now - CONCURRENCY_RETENTION_MS),
    ...REQUEST_ROLLUP_SIZES.map((size) =>
      db
        .prepare('DELETE FROM request_stats_rollup WHERE size = ? AND bucket < ?')
        .bind(size, now - REQUEST_ROLLUP_RETENTION_MS[size]),
    ),
    db.prepare('DELETE FROM client_issue_stats WHERE bucket < ?').bind(now - CONCURRENCY_RETENTION_MS),
    db.prepare('DELETE FROM overlay_daily_owners WHERE day < ?').bind(trendDayKey(now - TREND_MAX_DAYS * 86_400_000)),
  ]);
}

async function runOpsCron(env: Env, scheduledTime: number): Promise<void> {
  const db = getAnalyticsDb(env);

  if (!db) {
    return;
  }

  const startedAt = Date.now();
  let error: string | null = null;

  try {
    await ensureOpsSchema(db);
    const minute = new Date(scheduledTime).getUTCMinutes();
    const tasks: Array<Promise<unknown>> = [
      recordConcurrencySample(db, scheduledTime).then(() =>
        updateDailyTrend(db, scheduledTime, minute % TREND_REBUILD_EVERY_MINUTES === 0),
      ),
      flushRequestCounters(env),
    ];

    if (minute % HEALTH_CHECK_EVERY_MINUTES === 0) {
      tasks.push(runHealthChecks(env, db, scheduledTime));
    }

    if (minute === 7) {
      tasks.push(pruneOpsData(db, scheduledTime));
    }

    const results = await Promise.allSettled(tasks);

    // After the flush and health checks, so the alert sees this minute's numbers.
    if (minute % ALERT_EVERY_MINUTES === 0) {
      results.push(...(await Promise.allSettled([runAlertCheck(env, db, scheduledTime)])));
    }

    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');

    if (failure) {
      error = failure.reason instanceof Error ? failure.reason.message : String(failure.reason);
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }

  await writeCronState(db, {
    lastRunAt: startedAt,
    ok: error === null,
    error: error?.slice(0, 300) ?? null,
    durationMs: Date.now() - startedAt,
  });
}

const ERROR_RECENT_WINDOW_MS = 15 * 60_000;

interface OutcomeCounts {
  requests: number;
  ok: number;
  client4xx: number;
  rateLimited: number;
  server5xx: number;
  stale: number;
  network: number;
}

function emptyOutcomes(): OutcomeCounts {
  return { requests: 0, ok: 0, client4xx: 0, rateLimited: 0, server5xx: 0, stale: 0, network: 0 };
}

function addOutcome(target: OutcomeCounts, outcome: string, count: number): void {
  target.requests += count;
  if (outcome === 'ok') target.ok += count;
  else if (outcome === '4xx') target.client4xx += count;
  else if (outcome === '429') target.rateLimited += count;
  else if (outcome === '5xx') target.server5xx += count;
  else if (outcome === 'stale') target.stale += count;
  else if (outcome === 'network') target.network += count;
}

// ---------------------------------------------------------------------------
// Discord alerts: every few minutes the cron looks at the last ALERT_WINDOW_MS
// of traffic and posts to DISCORD_ALERT_WEBHOOK_URL when something crosses a
// threshold, again as a reminder while it lasts, and once when it clears.
// ---------------------------------------------------------------------------

const ALERT_EVERY_MINUTES = 5;
const ALERT_WINDOW_MS = 10 * 60_000;
const ALERT_REMINDER_MS = 2 * 60 * 60_000;
const ALERT_THRESHOLDS = {
  /** Worker 5xx: at least this many, and at least this share of requests. */
  server5xx: { min: 5, share: 0.05 },
  /** 429s the Worker sent to users. */
  rateLimited: { min: 10 },
  /**
   * NHL/ESPN calls refused (429/5xx) or unreachable. Opens only when at least
   * half the calls fail: below that most calls still succeed and overlays stay
   * within a minute of live. An open alert stays open while at least
   * `holdShare` still fail, so it doesn't flicker around the line.
   */
  upstream: { min: 10, share: 0.5, holdShare: 0.2 },
  /** Health checks failing in a row before alerting. */
  healthFailures: 2,
  /** Checks in a row a problem must be seen before alerting, and be gone before resolving. */
  confirmChecks: 2,
};

interface ActiveAlert {
  title: string;
  detail: string;
  since: number;
  lastSentAt: number;
  /** Consecutive checks it has been gone; resolved at ALERT_THRESHOLDS.confirmChecks. */
  clearChecks?: number;
  /** When it was first seen gone, for the "back to normal after" time. */
  clearSince?: number;
}

interface AlertState {
  active: Record<string, ActiveAlert>;
  /** Problems seen but not yet reported: key → consecutive checks seen. */
  pending?: Record<string, number>;
  lastCheckAt: number;
  lastSentAt: number | null;
  lastError: string | null;
}

interface AlertFinding {
  key: string;
  title: string;
  detail: string;
  /** Only bad enough to keep an open alert open, not to open one. */
  holdOnly?: boolean;
  /** Report on the first check (it already required failures in a row). */
  immediate?: boolean;
}

function isAlertingConfigured(env: Env): boolean {
  const url = env.DISCORD_ALERT_WEBHOOK_URL?.trim() ?? '';
  // localhost is accepted so the alerts can be tried against a mock under `wrangler dev`.
  return (
    /^https:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/webhooks\//.test(url) ||
    /^http:\/\/(?:localhost|127\.0\.0\.1):\d+\//.test(url)
  );
}

async function readAlertState(db: D1Database): Promise<AlertState> {
  const row = await db.prepare("SELECT value FROM ops_state WHERE key = 'alerts'").first<{ value: string }>();
  const empty: AlertState = { active: {}, lastCheckAt: 0, lastSentAt: null, lastError: null };

  try {
    return row ? { ...empty, ...(JSON.parse(row.value) as Partial<AlertState>) } : empty;
  } catch {
    return empty;
  }
}

async function writeAlertState(db: D1Database, state: AlertState, now: number): Promise<void> {
  await db
    .prepare(
      `
        INSERT INTO ops_state (key, value, updated_at) VALUES ('alerts', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `,
    )
    .bind(JSON.stringify(state), now)
    .run();
}

function describeShare(part: number, whole: number): string {
  return whole > 0 ? ` (${Math.round((part / whole) * 100)}% of ${whole.toLocaleString('en-US')} requests)` : '';
}

/** Looks at the last ALERT_WINDOW_MS and returns everything over a threshold. */
async function findAlertProblems(db: D1Database, now: number): Promise<AlertFinding[]> {
  const since = now - ALERT_WINDOW_MS;
  const [byRoute, health] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `
          SELECT route, outcome, SUM(count) AS count
          FROM request_stats
          WHERE bucket >= ?
          GROUP BY route, outcome
        `,
      )
      .bind(since),
    db
      .prepare(
        `
          SELECT check_name, ok, status_code, detail
          FROM health_checks
          WHERE checked_at >= ?
          ORDER BY checked_at DESC
        `,
      )
      .bind(now - (ALERT_THRESHOLDS.healthFailures + 1) * HEALTH_CHECK_EVERY_MINUTES * 60_000),
  ]);

  const worker = emptyOutcomes();
  const upstream = new Map<string, OutcomeCounts>();
  const worst5xxRoutes = new Map<string, number>();
  const worst429Routes = new Map<string, number>();

  for (const row of byRoute.results ?? []) {
    const route = String(row.route);
    const outcome = String(row.outcome);
    const count = getCount(row.count);

    if (route.startsWith('upstream:')) {
      const source = route.slice('upstream:'.length);
      const counts = upstream.get(source) ?? emptyOutcomes();
      addOutcome(counts, outcome, count);
      upstream.set(source, counts);
      continue;
    }

    addOutcome(worker, outcome, count);
    if (outcome === '5xx') worst5xxRoutes.set(route, (worst5xxRoutes.get(route) ?? 0) + count);
    if (outcome === '429') worst429Routes.set(route, (worst429Routes.get(route) ?? 0) + count);
  }

  const topRoutes = (routes: Map<string, number>) =>
    [...routes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([route, count]) => `${route} ${count}`)
      .join(', ');

  const minutes = Math.round(ALERT_WINDOW_MS / 60_000);
  const findings: AlertFinding[] = [];

  if (
    worker.server5xx >= ALERT_THRESHOLDS.server5xx.min &&
    worker.server5xx >= worker.requests * ALERT_THRESHOLDS.server5xx.share
  ) {
    findings.push({
      key: '5xx',
      title: 'Server errors (5xx)',
      detail: `${worker.server5xx} in the last ${minutes} min${describeShare(worker.server5xx, worker.requests)}. Routes: ${topRoutes(worst5xxRoutes)}.`,
    });
  }

  if (worker.rateLimited >= ALERT_THRESHOLDS.rateLimited.min) {
    findings.push({
      key: '429',
      title: 'Users rate limited (429)',
      detail: `${worker.rateLimited} in the last ${minutes} min${describeShare(worker.rateLimited, worker.requests)}. Routes: ${topRoutes(worst429Routes)}.`,
    });
  }

  for (const [source, counts] of upstream) {
    const refused = counts.rateLimited + counts.server5xx + counts.network;

    const share = counts.requests > 0 ? refused / counts.requests : 0;

    if (refused >= ALERT_THRESHOLDS.upstream.min && share >= ALERT_THRESHOLDS.upstream.holdShare) {
      const parts = [
        counts.rateLimited ? `${counts.rateLimited} × 429` : '',
        counts.server5xx ? `${counts.server5xx} × 5xx` : '',
        counts.network ? `${counts.network} unreachable` : '',
      ].filter(Boolean);
      findings.push({
        key: `upstream:${source}`,
        title: source === 'nhl-gamecenter' ? 'NHL game details failing' : `${source.toUpperCase()} API failing`,
        detail:
          source === 'nhl-gamecenter'
            ? `${refused} of ${counts.requests} calls failed in the last ${minutes} min (${parts.join(', ')}). Pregame stats and penalty cards may be missing; scores are not affected.`
            : `${refused} of ${counts.requests} calls failed in the last ${minutes} min (${parts.join(', ')}). Overlays are showing cached scores or none.`,
        holdOnly: share < ALERT_THRESHOLDS.upstream.share,
      });
    }
  }

  const healthByCheck = new Map<string, Array<Record<string, unknown>>>();
  for (const row of health.results ?? []) {
    const name = String(row.check_name);
    healthByCheck.set(name, [...(healthByCheck.get(name) ?? []), row]);
  }

  for (const [name, rows] of healthByCheck) {
    const latest = rows.slice(0, ALERT_THRESHOLDS.healthFailures);

    if (latest.length === ALERT_THRESHOLDS.healthFailures && latest.every((row) => getCount(row.ok) === 0)) {
      const reason = latest[0].detail ? String(latest[0].detail) : `HTTP ${latest[0].status_code ?? '?'}`;
      findings.push({
        key: `health:${name}`,
        title: `Health check down: ${name}`,
        detail: `Failed the last ${latest.length} checks (${reason}).`,
        immediate: true,
      });
    }
  }

  return findings;
}

const DISCORD_COLORS = { problem: 0xd9534f, reminder: 0xd28e05, resolved: 0x00a888, test: 0x338ced };

async function postDiscordAlert(
  env: Env,
  embeds: Array<{ title: string; description: string; color: number }>,
): Promise<void> {
  const dashboardUrl = env.ADMIN_DASHBOARD_URL?.trim();
  const response = await fetch(env.DISCORD_ALERT_WEBHOOK_URL!.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'Stream tools monitor',
      allowed_mentions: { parse: [] },
      // Discord allows 10 embeds per message.
      embeds: embeds.slice(0, 10).map((embed, index) => ({
        ...embed,
        description: embed.description.slice(0, 1500),
        ...(dashboardUrl && index === 0 ? { url: dashboardUrl } : {}),
        timestamp: new Date().toISOString(),
      })),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();

  if (!response.ok) {
    throw new Error(`Discord answered HTTP ${response.status}`);
  }
}

/** Compares what is wrong now with what was already reported: what to post, and the state to keep. */
function planAlerts(
  state: AlertState,
  findings: AlertFinding[],
  now: number,
): { embeds: Array<{ title: string; description: string; color: number }>; active: Record<string, ActiveAlert>; pending: Record<string, number> } {
  const current = new Set(findings.map((finding) => finding.key));
  const embeds: Array<{ title: string; description: string; color: number }> = [];
  const nextActive: Record<string, ActiveAlert> = {};
  const nextPending: Record<string, number> = {};
  const confirm = ALERT_THRESHOLDS.confirmChecks;

  for (const finding of findings) {
    const previous = state.active[finding.key];
    const { title, detail } = finding;

    if (!previous) {
      // Brief blips are common (the NHL refuses a burst, then recovers), so a
      // problem has to show up on `confirm` checks in a row before it is reported.
      if (finding.holdOnly) continue;
      const seen = (state.pending?.[finding.key] ?? 0) + 1;

      if (seen < confirm && !finding.immediate) {
        nextPending[finding.key] = seen;
        continue;
      }

      embeds.push({ title: `🔴 ${title}`, description: detail, color: DISCORD_COLORS.problem });
      // Count from the first check it was seen.
      nextActive[finding.key] = { title, detail, since: now - (seen - 1) * ALERT_EVERY_MINUTES * 60_000, lastSentAt: now };
    } else if (now - previous.lastSentAt >= ALERT_REMINDER_MS) {
      const minutes = Math.round((now - previous.since) / 60_000);
      embeds.push({
        title: `🟠 Still happening: ${title}`,
        description: `${detail}\nOngoing for ${minutes} min.`,
        color: DISCORD_COLORS.reminder,
      });
      nextActive[finding.key] = { title, detail, since: previous.since, lastSentAt: now };
    } else {
      nextActive[finding.key] = { title, detail, since: previous.since, lastSentAt: previous.lastSentAt };
    }
  }

  for (const [key, previous] of Object.entries(state.active)) {
    if (current.has(key)) continue;
    const clearChecks = (previous.clearChecks ?? 0) + 1;
    const clearSince = previous.clearSince ?? now;

    if (clearChecks < confirm) {
      // Gone on this check only: wait for the next one before calling it resolved.
      nextActive[key] = { ...previous, clearChecks, clearSince };
      continue;
    }

    const minutes = Math.max(1, Math.round((clearSince - previous.since) / 60_000));
    embeds.push({
      title: `🟢 Resolved: ${previous.title}`,
      description: `Back to normal after about ${minutes} min.`,
      color: DISCORD_COLORS.resolved,
    });
  }

  return { embeds, active: nextActive, pending: nextPending };
}

/** Checks for problems and tells Discord about anything new, ongoing or resolved. */
async function runAlertCheck(env: Env, db: D1Database, now: number): Promise<void> {
  if (!isAlertingConfigured(env)) {
    return;
  }

  const state = await readAlertState(db);
  const findings = await findAlertProblems(db, now);
  const { embeds, active: nextActive, pending: nextPending } = planAlerts(state, findings, now);

  let sendError: string | null = null;

  if (embeds.length) {
    try {
      await postDiscordAlert(env, embeds);
    } catch (error) {
      sendError = error instanceof Error ? error.message : String(error);
    }
  }

  // If Discord refused, keep the old state so the same alerts are retried next time.
  await writeAlertState(
    db,
    sendError
      ? { ...state, lastCheckAt: now, lastError: sendError }
      : {
          active: nextActive,
          pending: nextPending,
          lastCheckAt: now,
          lastSentAt: embeds.length ? now : state.lastSentAt,
          lastError: null,
        },
    now,
  );

}

/** Admin-only: POST sends a test message so the webhook can be checked from the dashboard. */
async function handleAlertTest(request: Request, env: Env): Promise<Response> {
  const headers = buildAnalyticsCorsHeaders();
  headers.set('Cache-Control', 'no-store');

  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers });
  }

  const access = await getAnalyticsAccess(request, env);

  if (!access.ok) {
    return jsonResponse({ error: access.error }, headers, access.status);
  }

  if (!isAlertingConfigured(env)) {
    return jsonResponse(
      { error: 'DISCORD_ALERT_WEBHOOK_URL is not set on the Worker.' },
      headers,
      409,
    );
  }

  try {
    await postDiscordAlert(env, [
      {
        title: '🔵 Test alert',
        description: 'Discord alerts are working. You will get a message here when errors spike or a health check goes down.',
        color: DISCORD_COLORS.test,
      },
    ]);
    return jsonResponse({ ok: true }, headers);
  } catch (error) {
    return jsonResponse(
      { error: error instanceof Error ? error.message : 'Discord did not accept the message.' },
      headers,
      502,
    );
  }
}

/** Errors users hit: Worker responses, upstream API refusals and what overlays report. */
/**
 * Request counts for the errors chart: the last hour from the minute table, longer ranges
 * from the hourly or daily rollup (a 24h pass over minutes read ~13k rows every refresh).
 */
function errorChartSource(rangeMs: number): { bucketMs: number; rollup: number | null } {
  if (rangeMs <= HOUR_MS) return { bucketMs: 60_000, rollup: null };
  if (rangeMs <= 7 * DAY_MS) return { bucketMs: HOUR_MS, rollup: HOUR_MS };
  return { bucketMs: DAY_MS, rollup: DAY_MS };
}

async function fetchErrorSummary(db: D1Database, now: number, since: number, rangeMs: number) {
  const recentSince = now - ERROR_RECENT_WINDOW_MS;
  const { bucketMs, rollup } = errorChartSource(rangeMs);
  const chartSince = Math.floor(since / bucketMs) * bucketMs;
  const [byBucketRoute, issueSeries, recent, recentIssues, issueKinds, overlaysWithIssues] =
    await db.batch<Record<string, unknown>>([
      rollup
        ? db
            .prepare(
              `
                SELECT bucket AS t, route, outcome, count AS n
                FROM request_stats_rollup
                WHERE size = ?1 AND bucket >= ?2
              `,
            )
            .bind(rollup, chartSince)
        : db
            .prepare(
              `
                SELECT (CAST(bucket AS INTEGER) / CAST(?1 AS INTEGER)) * CAST(?1 AS INTEGER) AS t, route, outcome,
                  SUM(count) AS n
                FROM request_stats
                WHERE bucket >= ?2
                GROUP BY t, route, outcome
              `,
            )
            .bind(bucketMs, chartSince),
      db
        .prepare(
          `
            SELECT (CAST(bucket AS INTEGER) / CAST(?1 AS INTEGER)) * CAST(?1 AS INTEGER) AS t, SUM(count) AS n
            FROM client_issue_stats
            WHERE bucket >= ?2
            GROUP BY t
          `,
        )
        .bind(bucketMs, chartSince),
      db
        .prepare(
          `
            SELECT CASE WHEN route LIKE 'upstream:%' THEN 'upstream' ELSE 'worker' END AS side, outcome, SUM(count) AS n
            FROM request_stats
            WHERE bucket >= ?
            GROUP BY side, outcome
          `,
        )
        .bind(recentSince),
      db.prepare('SELECT SUM(count) AS n FROM client_issue_stats WHERE bucket >= ?').bind(recentSince),
      db
        .prepare(
          `
            SELECT kind, overlay, SUM(count) AS n FROM client_issue_stats
            WHERE bucket >= ?
            GROUP BY kind, overlay
            ORDER BY n DESC
            LIMIT 30
          `,
        )
        .bind(since),
      db
        .prepare(
          `
            SELECT channel, overlay, owner_key, last_issue, last_issue_at, issue_count
            FROM overlay_presence
            WHERE last_seen >= ? AND last_issue_at >= ?
            ORDER BY last_issue_at DESC
            LIMIT 50
          `,
        )
        .bind(now - OVERLAY_PRESENCE_LIVE_MS, recentSince),
    ]);

  const points = new Map<number, OutcomeCounts & { overlayIssues: number }>();
  const pointAt = (t: number) => {
    let point = points.get(t);
    if (!point) {
      point = { ...emptyOutcomes(), overlayIssues: 0 };
      points.set(t, point);
    }
    return point;
  };

  for (const row of issueSeries.results ?? []) pointAt(getCount(row.t)).overlayIssues += getCount(row.n);

  const totals = emptyOutcomes();
  const routes = new Map<string, OutcomeCounts>();
  const upstream = new Map<string, OutcomeCounts>();

  for (const row of byBucketRoute.results ?? []) {
    const route = String(row.route);
    const outcome = String(row.outcome);
    const count = getCount(row.n);

    if (!route.startsWith('upstream:')) {
      addOutcome(pointAt(getCount(row.t)), outcome, count);
    }

    if (route.startsWith('upstream:')) {
      const source = route.slice('upstream:'.length);
      const entry = upstream.get(source) ?? emptyOutcomes();
      addOutcome(entry, outcome, count);
      upstream.set(source, entry);
    } else {
      const entry = routes.get(route) ?? emptyOutcomes();
      addOutcome(entry, outcome, count);
      routes.set(route, entry);
      addOutcome(totals, outcome, count);
    }
  }

  const recentWorker = emptyOutcomes();
  const recentUpstream = emptyOutcomes();

  for (const row of recent.results ?? []) {
    addOutcome(row.side === 'upstream' ? recentUpstream : recentWorker, String(row.outcome), getCount(row.n));
  }

  const errorScore = (entry: OutcomeCounts) => entry.server5xx * 3 + entry.rateLimited * 2 + entry.client4xx + entry.stale;

  return {
    recentWindowMs: ERROR_RECENT_WINDOW_MS,
    bucketMs,
    series: [...points.entries()]
      .sort(([a], [b]) => a - b)
      .map(([t, point]) => ({
        t,
        requests: point.requests,
        server5xx: point.server5xx,
        rateLimited: point.rateLimited,
        client4xx: point.client4xx,
        stale: point.stale,
        overlayIssues: point.overlayIssues,
      })),
    totals,
    recent: {
      worker: recentWorker,
      upstream: recentUpstream,
      overlayIssues: getCount(recentIssues.results?.[0]?.n),
    },
    routes: [...routes.entries()]
      .map(([route, counts]) => ({ route, ...counts }))
      .sort((a, b) => errorScore(b) - errorScore(a) || b.requests - a.requests),
    upstream: [...upstream.entries()].map(([source, counts]) => ({ source, ...counts })),
    issueKinds: (issueKinds.results ?? []).map((row) => ({
      kind: String(row.kind),
      overlay: String(row.overlay),
      count: getCount(row.n),
    })),
    overlaysWithIssues: (overlaysWithIssues.results ?? []).map((row) => ({
      channel: typeof row.channel === 'string' ? row.channel : null,
      overlay: String(row.overlay),
      owner: String(row.owner_key).split(':')[0],
      issue: typeof row.last_issue === 'string' ? row.last_issue : null,
      at: getCount(row.last_issue_at),
      count: getCount(row.issue_count),
    })),
  };
}

// `daily` ranges reach past the minute samples (kept ~35 days), so their
// concurrency comes from the per-day summary kept for TREND_MAX_DAYS.
const DASHBOARD_RANGES: Record<string, { rangeMs: number; bucketMs: number; daily?: boolean }> = {
  '1h': { rangeMs: 3_600_000, bucketMs: 60_000 },
  '24h': { rangeMs: 86_400_000, bucketMs: 5 * 60_000 },
  '7d': { rangeMs: 7 * 86_400_000, bucketMs: 3_600_000 },
  '30d': { rangeMs: 30 * 86_400_000, bucketMs: 6 * 3_600_000 },
  '90d': { rangeMs: 90 * 86_400_000, bucketMs: 86_400_000, daily: true },
  '1y': { rangeMs: 365 * 86_400_000, bucketMs: 86_400_000, daily: true },
};

/** Concurrency for long ranges, one point per day from overlay_daily_stats. */
async function fetchDailyConcurrency(db: D1Database, since: number) {
  await ensureOpsSchema(db);
  const rows =
    (
      await db
        .prepare(
          `
            SELECT day_start, peak_overlays, peak_owners, avg_overlays, samples
            FROM overlay_daily_stats
            WHERE day_start >= ?
            ORDER BY day_start
          `,
        )
        .bind(since)
        .all<Record<string, unknown>>()
    ).results ?? [];
  let peak: { overlays: number; owners: number; at: number } | null = null;
  let peakOwners = 0;
  let weighted = 0;
  let samples = 0;

  for (const row of rows) {
    const overlays = getCount(row.peak_overlays);
    const owners = getCount(row.peak_owners);
    const daySamples = getCount(row.samples);
    if (!peak || overlays > peak.overlays) peak = { overlays, owners, at: getCount(row.day_start) };
    peakOwners = Math.max(peakOwners, owners);
    weighted += Number(row.avg_overlays ?? 0) * daySamples;
    samples += daySamples;
  }

  return {
    series: rows.map((row) => ({
      t: getCount(row.day_start),
      overlays: getCount(row.peak_overlays),
      owners: getCount(row.peak_owners),
    })),
    peak,
    peakOwners,
    averageOverlays: samples ? Math.round((weighted / samples) * 10) / 10 : 0,
    samples,
  };
}

// Per-isolate cache of dashboard responses: however many admin tabs are open,
// each range reads D1 at most once per window. "Run checks now" (POST) skips it.
const DASHBOARD_CACHE_MS = 60_000;
const DASHBOARD_LONG_CACHE_MS = 5 * 60_000;
const dashboardCache = new Map<string, { body: unknown; expiresAt: number }>();

async function handleAnalyticsDashboard(request: Request, env: Env): Promise<Response> {
  const headers = buildAnalyticsCorsHeaders();
  headers.set('Cache-Control', 'no-store');
  const db = getAnalyticsDb(env);

  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers });
  }

  const access = await getAnalyticsAccess(request, env);

  if (!access.ok) {
    return jsonResponse({ error: access.error }, headers, access.status);
  }

  if (!db) {
    return jsonResponse({ error: 'Analytics storage is not configured.' }, headers, 503);
  }

  const url = new URL(request.url);
  const range = DASHBOARD_RANGES[url.searchParams.get('range') ?? ''] ? url.searchParams.get('range')! : '24h';
  const { rangeMs, bucketMs, daily } = DASHBOARD_RANGES[range];
  const now = Date.now();
  const cached = dashboardCache.get(range);

  if (request.method === 'GET' && cached && cached.expiresAt > now) {
    return jsonResponse(cached.body, headers);
  }
  const since = now - rangeMs;
  const healthSince = now - Math.min(rangeMs, HEALTH_RETENTION_MS);

  try {
    await ensureOpsSchema(db);

    // POST = "Run checks now": take a fresh sample and probe everything first.
    if (request.method === 'POST') {
      await Promise.all([recordConcurrencySample(db, now), runHealthChecks(env, db, now), flushRequestCounters(env)]);
    }

    const [series, byOverlay, lastSample, lastHeartbeat, healthTotals, latest, recent, incidents] =
      await db.batch<Record<string, unknown>>([
        db
          .prepare(
            `
              SELECT (CAST(bucket AS INTEGER) / CAST(?1 AS INTEGER)) * CAST(?1 AS INTEGER) AS t,
                MAX(overlays) AS overlays, MAX(owners) AS owners,
                SUM(overlays) AS sum_overlays, COUNT(*) AS samples
              FROM overlay_concurrency_samples
              WHERE overlay = 'all' AND bucket >= ?2
              GROUP BY t
              ORDER BY t
            `,
          )
          // Daily ranges use the per-day rows instead: read no minute samples for them.
          .bind(bucketMs, daily ? now : since),
        db
          .prepare(
            `
              SELECT overlay, MAX(overlays) AS peak_overlays, MAX(owners) AS peak_owners
              FROM overlay_concurrency_samples
              WHERE overlay IN (${[...OVERLAY_PRESENCE_KINDS].map((kind) => `'${kind}'`).join(', ')}) AND bucket >= ?
              GROUP BY overlay
            `,
          )
          .bind(since),
        db.prepare(
          "SELECT MAX(bucket) AS last_sample FROM overlay_concurrency_samples WHERE overlay = 'all'",
        ),
        db.prepare('SELECT MAX(last_seen) AS last_seen FROM overlay_presence'),
        db
          .prepare(
            `
              SELECT check_name, COUNT(*) AS total, SUM(ok) AS ok_count, AVG(latency_ms) AS avg_latency
              FROM health_checks INDEXED BY idx_health_checks_time
              WHERE checked_at >= ?
              GROUP BY check_name
            `,
          )
          .bind(healthSince),
        // Latest and recent checks only look back a few hours (checks run every few minutes).
        db
          .prepare(
            `
              SELECT h.check_name, h.checked_at, h.ok, h.latency_ms, h.status_code, h.detail
              FROM health_checks h
              JOIN (
                SELECT check_name, MAX(checked_at) AS latest FROM health_checks INDEXED BY idx_health_checks_time
                WHERE checked_at >= ?
                GROUP BY check_name
              ) x ON x.check_name = h.check_name AND x.latest = h.checked_at
            `,
          )
          .bind(now - HEALTH_LATEST_LOOKBACK_MS),
        db
          .prepare(
            `
              SELECT check_name, checked_at, ok, latency_ms FROM (
                SELECT check_name, checked_at, ok, latency_ms,
                  ROW_NUMBER() OVER (PARTITION BY check_name ORDER BY checked_at DESC) AS rn
                FROM health_checks INDEXED BY idx_health_checks_time
                WHERE checked_at >= ?
              ) WHERE rn <= 48
              ORDER BY checked_at ASC
            `,
          )
          .bind(now - (48 + 2) * HEALTH_CHECK_EVERY_MINUTES * 60_000),
        db
          .prepare(
            `
              SELECT check_name, checked_at, latency_ms, status_code, detail
              FROM health_checks INDEXED BY idx_health_checks_time
              WHERE ok = 0 AND checked_at >= ?
              ORDER BY checked_at DESC
              LIMIT 20
            `,
          )
          .bind(healthSince),
      ]);
    const errors = await fetchErrorSummary(db, now, since, rangeMs);
    const cronRow = await db.prepare("SELECT value FROM ops_state WHERE key = 'cron'").first<{ value: string }>();
    let cron: CronState | null = null;

    try {
      cron = cronRow ? (JSON.parse(cronRow.value) as CronState) : null;
    } catch {
      cron = null;
    }

    const live = await fetchLiveOverlaySummary(db);
    const alertState = await readAlertState(db);
    const totalsByCheck = new Map((healthTotals.results ?? []).map((row) => [String(row.check_name), row]));
    const recentByCheck = new Map<string, Array<{ t: number; ok: boolean; latencyMs: number }>>();

    for (const row of recent.results ?? []) {
      const name = String(row.check_name);
      const list = recentByCheck.get(name) ?? [];
      list.push({ t: getCount(row.checked_at), ok: getCount(row.ok) === 1, latencyMs: getCount(row.latency_ms) });
      recentByCheck.set(name, list);
    }

    // Peak and average come from the chart's own rows (one read instead of three).
    const seriesRows = series.results ?? [];
    let peakSeriesRow: Record<string, unknown> | null = null;
    let sampleCount = 0;
    let overlaySum = 0;
    let peakOwners = 0;
    for (const row of seriesRows) {
      if (!peakSeriesRow || getCount(row.overlays) > getCount(peakSeriesRow.overlays)) peakSeriesRow = row;
      sampleCount += getCount(row.samples);
      overlaySum += getCount(row.sum_overlays);
      peakOwners = Math.max(peakOwners, getCount(row.owners));
    }
    const dailyConcurrency = daily ? await fetchDailyConcurrency(db, since) : null;

    const body = {
        generatedAt: now,
        range,
        rangeMs,
        bucketMs,
        live,
        lastHeartbeatAt: getCount(lastHeartbeat.results?.[0]?.last_seen) || null,
        lastSampleAt: getCount(lastSample.results?.[0]?.last_sample) || null,
        cron,
        errors,
        alerts: {
          configured: isAlertingConfigured(env),
          intervalMinutes: ALERT_EVERY_MINUTES,
          windowMs: ALERT_WINDOW_MS,
          active: Object.entries(alertState.active).map(([key, alert]) => ({ key, ...alert })),
          lastCheckAt: alertState.lastCheckAt || null,
          lastSentAt: alertState.lastSentAt,
          lastError: alertState.lastError,
        },
        concurrency: {
          ...(dailyConcurrency ?? {
            series: seriesRows.map((row) => ({
              t: getCount(row.t),
              overlays: getCount(row.overlays),
              owners: getCount(row.owners),
            })),
            peak: peakSeriesRow
              ? {
                  overlays: getCount(peakSeriesRow.overlays),
                  owners: getCount(peakSeriesRow.owners),
                  at: getCount(peakSeriesRow.t),
                }
              : null,
            peakOwners,
            averageOverlays: sampleCount ? Math.round((overlaySum / sampleCount) * 10) / 10 : 0,
            samples: sampleCount,
          }),
          byOverlay: (byOverlay.results ?? []).map((row) => ({
            overlay: String(row.overlay),
            peakOverlays: getCount(row.peak_overlays),
            peakOwners: getCount(row.peak_owners),
          })),
        },
        health: {
          intervalMinutes: HEALTH_CHECK_EVERY_MINUTES,
          windowMs: now - healthSince,
          checks: (latest.results ?? []).map((row) => {
            const name = String(row.check_name);
            const totals = totalsByCheck.get(name);
            const total = getCount(totals?.total);
            return {
              name,
              ok: getCount(row.ok) === 1,
              checkedAt: getCount(row.checked_at),
              latencyMs: getCount(row.latency_ms),
              statusCode: row.status_code == null ? null : getCount(row.status_code),
              detail: typeof row.detail === 'string' ? row.detail : null,
              uptime: total ? getCount(totals?.ok_count) / total : null,
              checks: total,
              avgLatencyMs: Math.round(getCount(totals?.avg_latency)),
              recent: recentByCheck.get(name) ?? [],
            };
          }),
          incidents: (incidents.results ?? []).map((row) => ({
            name: String(row.check_name),
            at: getCount(row.checked_at),
            latencyMs: getCount(row.latency_ms),
            statusCode: row.status_code == null ? null : getCount(row.status_code),
            detail: typeof row.detail === 'string' ? row.detail : null,
          })),
        },
      };
    dashboardCache.set(range, {
      body,
      expiresAt: now + (rangeMs <= 86_400_000 ? DASHBOARD_CACHE_MS : DASHBOARD_LONG_CACHE_MS) - 2_000,
    });
    return jsonResponse(body, headers);
  } catch {
    return jsonResponse({ error: 'Dashboard query failed.' }, headers, 500);
  }
}

/** Tells the signed-in caller whether they can open the admin dashboard. */
async function handleAnalyticsAccess(request: Request, env: Env): Promise<Response> {
  const headers = buildAnalyticsCorsHeaders();
  headers.set('Cache-Control', 'no-store');

  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers });
  }

  const access = await getAnalyticsAccess(request, env);
  return jsonResponse(
    access.ok
      ? { admin: true, login: access.login ?? null }
      : { admin: false, error: access.error },
    headers,
    access.ok || access.status === 401 || access.status === 403 ? 200 : access.status,
  );
}

async function fetchLiveOverlaySummary(db: D1Database): Promise<LiveOverlaySummary> {
  await ensureOverlayPresenceSchema(db);
  const cutoff = Date.now() - OVERLAY_PRESENCE_LIVE_MS;
  const [totals, byOverlay, channels] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `
          SELECT COUNT(*) AS overlays, COUNT(DISTINCT owner_key) AS owners
          FROM overlay_presence
          WHERE last_seen >= ?
        `,
      )
      .bind(cutoff),
    db
      .prepare(
        `
          SELECT overlay, COUNT(*) AS overlays, COUNT(DISTINCT owner_key) AS owners
          FROM overlay_presence
          WHERE last_seen >= ?
          GROUP BY overlay
          ORDER BY overlays DESC
        `,
      )
      .bind(cutoff),
    db
      .prepare(
        `
          SELECT channel, overlay, MIN(started_at) AS since
          FROM overlay_presence
          WHERE last_seen >= ? AND channel IS NOT NULL
          GROUP BY channel, overlay
          ORDER BY since ASC
          LIMIT 200
        `,
      )
      .bind(cutoff),
  ]);
  const totalsRow = totals.results?.[0];

  return {
    overlays: getCount(totalsRow?.overlays),
    owners: getCount(totalsRow?.owners),
    byOverlay: (byOverlay.results ?? []).map((row) => ({
      overlay: String(row.overlay),
      overlays: getCount(row.overlays),
      owners: getCount(row.owners),
    })),
    channels: (channels.results ?? []).map((row) => ({
      channel: String(row.channel),
      overlay: String(row.overlay),
      since: getCount(row.since),
    })),
    windowSeconds: OVERLAY_PRESENCE_LIVE_MS / 1000,
  };
}

// ---------------------------------------------------------------------------
// Daily trend: one row per day (peak, average and unique live streamers),
// rolled up every minute from the samples and kept for good, so the trend
// reaches past the 35 days the minute samples are kept.
// ---------------------------------------------------------------------------

/** Days start at midnight here, where most streamers using the tool are. */
const TREND_TIMEZONE = 'America/Toronto';
const TREND_MAX_DAYS = 400;

function trendDayKey(t: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TREND_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(t));
}

/** Milliseconds between UTC and TREND_TIMEZONE at time t. */
function trendOffsetMs(t: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TREND_TIMEZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
      .formatToParts(new Date(t))
      .map((part) => [part.type, Number(part.value)]),
  );
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** UTC time of local midnight starting `day` (YYYY-MM-DD). */
function trendDayStart(day: string): number {
  const [year, month, date] = day.split('-').map(Number);
  const guess = Date.UTC(year, month - 1, date);
  const first = guess - trendOffsetMs(guess);
  // Recheck once: the offset at midnight can differ from noon-UTC's on DST days.
  return guess - trendOffsetMs(first);
}

function nextTrendDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

/** Rebuilds one day's row from the minute samples (and the owners seen, when tracked). */
function upsertTrendDay(db: D1Database, day: string, countOwners: boolean): D1PreparedStatement {
  const start = trendDayStart(day);
  const end = trendDayStart(nextTrendDay(day));
  return db
    .prepare(
      `
        INSERT INTO overlay_daily_stats
          (day, day_start, peak_overlays, peak_owners, avg_overlays, avg_owners, samples, unique_owners)
        SELECT ?1, ?2, MAX(overlays), MAX(owners), AVG(overlays), AVG(owners), COUNT(*),
          ${countOwners ? '(SELECT COUNT(*) FROM overlay_daily_owners WHERE day = ?1)' : 'NULL'}
        FROM overlay_concurrency_samples
        WHERE overlay = 'all' AND bucket >= ?2 AND bucket < ?3
        HAVING COUNT(*) > 0
        ON CONFLICT(day) DO UPDATE SET
          day_start = excluded.day_start,
          peak_overlays = excluded.peak_overlays,
          peak_owners = excluded.peak_owners,
          avg_overlays = excluded.avg_overlays,
          avg_owners = excluded.avg_owners,
          samples = excluded.samples,
          unique_owners = COALESCE(excluded.unique_owners, overlay_daily_stats.unique_owners)
      `,
    )
    .bind(day, start, end);
}

/** Runs each minute after the sample: notes who is live today and refreshes today's row. */
async function updateDailyTrend(db: D1Database, now: number, rebuild = true): Promise<void> {
  const day = trendDayKey(now);
  const previousDay = trendDayKey(now - 2 * TREND_REBUILD_EVERY_MINUTES * 60_000);
  await db.batch([
    db
      .prepare(
        `
          INSERT OR IGNORE INTO overlay_daily_owners (day, owner_key)
          SELECT ?, owner_key FROM overlay_presence WHERE last_seen >= ? GROUP BY owner_key
        `,
      )
      .bind(day, now - OVERLAY_PRESENCE_LIVE_MS),
    ...(rebuild ? [upsertTrendDay(db, day, true)] : []),
    // Just after midnight: close out yesterday with its last minutes.
    ...(rebuild && previousDay !== day ? [upsertTrendDay(db, previousDay, true)] : []),
  ]);
}

/**
 * Fills days that have minute samples but no daily row yet (the samples from
 * before the trend existed). Unique streamers stay unknown for those days.
 */
async function backfillDailyTrend(db: D1Database, now: number): Promise<void> {
  const row = await db
    .prepare(
      `
        SELECT
          (SELECT MIN(bucket) FROM overlay_concurrency_samples WHERE overlay = 'all') AS first_sample,
          (SELECT GROUP_CONCAT(day) FROM overlay_daily_stats WHERE day_start >= ?) AS known
      `,
    )
    .bind(now - CONCURRENCY_RETENTION_MS - 2 * 86_400_000)
    .first<{ first_sample: number | null; known: string | null }>();

  if (!row?.first_sample) return;

  const known = new Set((row.known ?? '').split(',').filter(Boolean));
  const today = trendDayKey(now);
  const missing: string[] = [];

  for (let day = trendDayKey(row.first_sample); day < today && missing.length < 60; day = nextTrendDay(day)) {
    if (!known.has(day)) missing.push(day);
  }

  if (missing.length) {
    await db.batch(missing.map((day) => upsertTrendDay(db, day, false)));
  }
}

/** Admin-only: daily live streamer trend, plus this week against last week. */
async function handleAnalyticsTrend(request: Request, env: Env): Promise<Response> {
  const headers = buildAnalyticsCorsHeaders();
  headers.set('Cache-Control', 'no-store');
  const db = getAnalyticsDb(env);

  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers });
  }

  if (!db) {
    return jsonResponse({ error: 'Analytics storage is not configured.' }, headers, 503);
  }

  const access = await getAnalyticsAccess(request, env);

  if (!access.ok) {
    return jsonResponse({ error: access.error }, headers, access.status);
  }

  const days = getInteger(new URL(request.url).searchParams.get('days'), 90, 7, 365);
  const now = Date.now();
  const today = trendDayKey(now);
  const startDay = trendDayKey(now - (days - 1) * 86_400_000);
  const weekStart = trendDayKey(now - 6 * 86_400_000);
  const previousWeekStart = trendDayKey(now - 13 * 86_400_000);

  try {
    await ensureOpsSchema(db);
    await backfillDailyTrend(db, now);
    await updateDailyTrend(db, now);
    const [daily, weeks, firstTracked] = await db.batch<Record<string, unknown>>([
      db
        .prepare(
          `
            SELECT day, day_start, peak_overlays, peak_owners, avg_overlays, avg_owners, unique_owners
            FROM overlay_daily_stats
            WHERE day >= ?
            ORDER BY day
          `,
        )
        .bind(startDay),
      db
        .prepare(
          `
            SELECT
              (SELECT COUNT(DISTINCT owner_key) FROM overlay_daily_owners WHERE day >= ?1) AS this_week,
              (SELECT COUNT(DISTINCT owner_key) FROM overlay_daily_owners WHERE day >= ?2 AND day < ?1) AS last_week,
              (SELECT MAX(peak_owners) FROM overlay_daily_stats WHERE day >= ?1) AS this_week_peak,
              (SELECT MAX(peak_owners) FROM overlay_daily_stats WHERE day >= ?2 AND day < ?1) AS last_week_peak
          `,
        )
        .bind(weekStart, previousWeekStart),
      db.prepare('SELECT MIN(day) AS first_day FROM overlay_daily_owners'),
    ]);
    const week = weeks.results?.[0] ?? {};
    const firstUniqueDay = (firstTracked.results?.[0]?.first_day as string | null) ?? null;
    // Last week's unique count is only meaningful if tracking covered all of it.
    const lastWeekComplete = firstUniqueDay !== null && firstUniqueDay <= previousWeekStart;

    return jsonResponse(
      {
        generatedAt: now,
        days,
        timezone: TREND_TIMEZONE,
        today,
        todayStart: trendDayStart(today),
        firstUniqueDay,
        points: (daily.results ?? []).map((row) => ({
          day: String(row.day),
          t: getCount(row.day_start),
          peakOverlays: getCount(row.peak_overlays),
          peakOwners: getCount(row.peak_owners),
          avgOverlays: Math.round(Number(row.avg_overlays ?? 0) * 10) / 10,
          avgOwners: Math.round(Number(row.avg_owners ?? 0) * 10) / 10,
          uniqueOwners: row.unique_owners === null || row.unique_owners === undefined ? null : getCount(row.unique_owners),
        })),
        week: {
          uniqueOwners: getCount(week.this_week),
          previousUniqueOwners: lastWeekComplete ? getCount(week.last_week) : null,
          peakOwners: getCount(week.this_week_peak),
          previousPeakOwners:
            week.last_week_peak === null || week.last_week_peak === undefined ? null : getCount(week.last_week_peak),
        },
      },
      headers,
    );
  } catch {
    return jsonResponse({ error: 'Unable to load the trend.' }, headers, 500);
  }
}

const USERS_LIMIT = 300;

/**
 * Admin-only, for debugging: one row per install (or live overlay without one)
 * with where and on what it was last seen. Uses what events and heartbeats
 * already store; nothing new is collected for it.
 */
async function handleAnalyticsUsers(request: Request, env: Env): Promise<Response> {
  const headers = buildAnalyticsCorsHeaders();
  headers.set('Cache-Control', 'no-store');
  const db = getAnalyticsDb(env);

  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers });
  }

  if (!db) {
    return jsonResponse({ error: 'Analytics storage is not configured.' }, headers, 503);
  }

  const access = await getAnalyticsAccess(request, env);

  if (!access.ok) {
    return jsonResponse({ error: access.error }, headers, access.status);
  }

  const days = getInteger(new URL(request.url).searchParams.get('days'), 7, 1, 365);
  const now = Date.now();
  const since = now - days * 86_400_000;

  try {
    await ensureOverlayPresenceSchema(db);
    const columns = await getAnalyticsTableColumns(db);
    const col = (name: string) => (columns.has(name) ? name : `NULL AS ${name}`);
    const placeColumns = [
      'country',
      'region',
      'city',
      'as_organization',
      'browser_family',
      'platform',
      // What the overlay was set up with.
      'mode',
      'style',
      'layout',
      'show_clock',
      'teams_key',
      'sport',
      'goal_animation',
      'muted',
      'page_url',
      'app_version',
      'build_number',
      'network_key',
    ]
      .map(col)
      .join(', ');
    // Latest event of each kind per install: overlay loads come from OBS, the
    // rest from the browser the streamer set things up in.
    const latestOf = (types: string) => `
      SELECT install_id, recorded_at, pathname, ${placeColumns}
      FROM (
        SELECT install_id, recorded_at, pathname, ${placeColumns},
          ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY recorded_at DESC, id DESC) AS rn
        FROM analytics_events
        WHERE recorded_at >= ? AND event_type IN (${types})
      )
      WHERE rn = 1
    `;
    const overlayTypes = "'overlay_loaded', 'live_goal_overlay_loaded'";
    const setupTypes = "'settings_opened', 'overlay_link_copied'";

    const [installs, overlayPlaces, setupPlaces, presence] = await db.batch<Record<string, unknown>>([
      db
        .prepare(
          `
            SELECT install_id, MIN(recorded_at) AS first_seen, MAX(recorded_at) AS last_seen,
              SUM(CASE WHEN event_type IN (${overlayTypes}) THEN 1 ELSE 0 END) AS overlay_loads,
              SUM(CASE WHEN event_type = 'settings_opened' THEN 1 ELSE 0 END) AS settings_views,
              SUM(CASE WHEN event_type = 'overlay_link_copied' THEN 1 ELSE 0 END) AS link_copies
            FROM analytics_events
            WHERE recorded_at >= ?
            GROUP BY install_id
            ORDER BY last_seen DESC
            LIMIT ${USERS_LIMIT}
          `,
        )
        .bind(since),
      db.prepare(latestOf(overlayTypes)).bind(since),
      db.prepare(latestOf(setupTypes)).bind(since),
      db.prepare(
        `
          SELECT instance_id, overlay, owner_key, channel, install_id, started_at, last_seen,
            issue_count, last_issue, last_issue_at, country, region, city, platform, browser, page_url,
            app_version, build_number, network_key
          FROM overlay_presence
          ORDER BY last_seen DESC
          LIMIT ${USERS_LIMIT}
        `,
      ),
    ]);

    const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
    const place = (row: Record<string, unknown> | undefined) =>
      row
        ? {
            at: getCount(row.recorded_at ?? row.last_seen),
            country: text(row.country),
            region: text(row.region),
            city: text(row.city),
            network: text(row.as_organization),
            browser: text(row.browser_family ?? row.browser),
            platform: text(row.platform),
            path: text(row.pathname),
            url: text(row.page_url),
            version: text(row.app_version),
            build: text(row.build_number),
            networkKey: text(row.network_key),
          }
        : null;
    const flag = (value: unknown) => (value === null || value === undefined ? null : getCount(value) === 1);
    // The overlay's own settings, from its latest load (or, before it ever loaded, the copied link).
    const settingsOf = (row: Record<string, unknown> | undefined) =>
      row
        ? {
            at: getCount(row.recorded_at),
            path: text(row.pathname),
            sport: text(row.sport),
            teams: text(row.teams_key),
            mode: text(row.mode),
            style: text(row.style),
            layout: text(row.layout),
            goalAnimation: text(row.goal_animation),
            showClock: flag(row.show_clock),
            sound: row.muted === null || row.muted === undefined ? null : getCount(row.muted) === 0,
          }
        : null;
    const byInstall = (result: D1Result<Record<string, unknown>>) =>
      new Map((result.results ?? []).map((row) => [String(row.install_id), row]));
    const overlayByInstall = byInstall(overlayPlaces);
    const setupByInstall = byInstall(setupPlaces);

    type UserRow = {
      id: string;
      installId: string | null;
      channel: string | null;
      firstSeen: number | null;
      lastSeen: number;
      overlayLoads: number;
      settingsViews: number;
      linkCopies: number;
      overlay: ReturnType<typeof place>;
      setup: ReturnType<typeof place>;
      settings: ReturnType<typeof settingsOf>;
      live: Array<{
        overlay: string;
        since: number;
        lastSeen: number;
        issues: number;
        lastIssue: string | null;
        url: string | null;
        version: string | null;
        build: string | null;
      }>;
    };
    const users = new Map<string, UserRow>();

    for (const row of installs.results ?? []) {
      const installId = String(row.install_id);
      users.set(`install:${installId}`, {
        id: `install:${installId}`,
        installId,
        channel: null,
        firstSeen: getCount(row.first_seen),
        lastSeen: getCount(row.last_seen),
        overlayLoads: getCount(row.overlay_loads),
        settingsViews: getCount(row.settings_views),
        linkCopies: getCount(row.link_copies),
        overlay: place(overlayByInstall.get(installId)),
        setup: place(setupByInstall.get(installId)),
        settings: settingsOf(overlayByInstall.get(installId) ?? setupByInstall.get(installId)),
        live: [],
      });
    }

    const liveCutoff = now - OVERLAY_PRESENCE_LIVE_MS;

    for (const row of presence.results ?? []) {
      const installId = text(row.install_id);
      const key = installId ? `install:${installId}` : String(row.owner_key);
      const lastSeen = getCount(row.last_seen);
      const user =
        users.get(key) ??
        ({
          id: key,
          installId,
          channel: null,
          firstSeen: null,
          lastSeen,
          overlayLoads: 0,
          settingsViews: 0,
          linkCopies: 0,
          overlay: null,
          setup: null,
          settings: null,
          live: [],
        } satisfies UserRow);
      users.set(key, user);
      user.channel = user.channel ?? text(row.channel);
      user.lastSeen = Math.max(user.lastSeen, lastSeen);

      // The heartbeat is the freshest word on where the overlay runs.
      if (row.country && (!user.overlay || lastSeen >= user.overlay.at)) {
        user.overlay = {
          ...place(row)!,
          network: user.overlay?.network ?? null,
          path: user.overlay?.path ?? null,
          url: text(row.page_url) ?? user.overlay?.url ?? null,
          version: text(row.app_version) ?? user.overlay?.version ?? null,
          build: text(row.build_number) ?? user.overlay?.build ?? null,
          networkKey: text(row.network_key) ?? user.overlay?.networkKey ?? null,
        };
      }

      if (lastSeen >= liveCutoff) {
        user.live.push({
          overlay: String(row.overlay),
          since: getCount(row.started_at),
          lastSeen,
          issues: getCount(row.issue_count),
          lastIssue: text(row.last_issue),
          url: text(row.page_url),
          version: text(row.app_version),
          build: text(row.build_number),
        });
      }
    }

    const rows = [...users.values()].sort(
      (a, b) => Number(b.live.length > 0) - Number(a.live.length > 0) || b.lastSeen - a.lastSeen,
    );

    return jsonResponse(
      { generatedAt: now, days, limit: USERS_LIMIT, liveWindowSeconds: OVERLAY_PRESENCE_LIVE_MS / 1000, users: rows },
      headers,
    );
  } catch {
    return jsonResponse({ error: 'Unable to load users.' }, headers, 500);
  }
}

const LOGGED_REQUESTS_SCRIPT = 'nhl-live-feed-worker';
const LOGGED_REQUESTS_DEFAULT_HOURS = 24;
// Cloudflare keeps Workers Logs for 7 days and queries at most 7 days at once.
const LOGGED_REQUESTS_MAX_HOURS = 168;
// Events read per page, and pages read, when matching by network.
const LOGGED_REQUESTS_PAGE_SIZE = 2000;
const LOGGED_REQUESTS_MAX_PAGES = 3;
const LOGGED_REQUESTS_MAX_RESULTS = 200;

interface TelemetryEvent {
  timestamp?: number;
  $metadata?: { id?: string; timestampNs?: string };
  $workers?: {
    outcome?: string;
    wallTimeMs?: number;
    event?: {
      request?: {
        method?: string;
        url?: string;
        headers?: Record<string, string>;
        cf?: Record<string, unknown>;
      };
      response?: { status?: number };
    };
  };
}

/** One page of this worker's logged requests from Cloudflare's observability API. */
async function queryTelemetryEvents(
  env: Env,
  from: number,
  to: number,
  filters: Array<Record<string, unknown>>,
  offset?: string,
): Promise<TelemetryEvent[]> {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID!.trim()}/workers/observability/telemetry/query`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CF_OBSERVABILITY_TOKEN!.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        queryId: 'admin-logged-requests',
        timeframe: { from, to },
        view: 'events',
        limit: LOGGED_REQUESTS_PAGE_SIZE,
        dry: true,
        ...(offset ? { offset, offsetDirection: 'next' } : {}),
        parameters: {
          filterCombination: 'and',
          filters: [
            { kind: 'filter', key: '$workers.scriptName', type: 'string', operation: 'eq', value: LOGGED_REQUESTS_SCRIPT },
            { kind: 'filter', key: '$workers.eventType', type: 'string', operation: 'eq', value: 'fetch' },
            ...filters,
          ],
        },
      }),
    },
  );
  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    errors?: Array<{ message?: string }>;
    result?: { events?: { events?: TelemetryEvent[] } };
  } | null;

  if (!response.ok || !body?.success) {
    const reason = body?.errors?.[0]?.message ?? `HTTP ${response.status}`;
    throw Object.assign(new Error(`Cloudflare logs: ${reason}`), { status: response.status });
  }

  return body.result?.events?.events ?? [];
}

function telemetryEventTime(event: TelemetryEvent): number {
  if (typeof event.timestamp === 'number') return event.timestamp;
  const ns = Number(event.$metadata?.timestampNs);
  return Number.isFinite(ns) ? Math.floor(ns / 1e6) : 0;
}

function telemetryEventIp(event: TelemetryEvent): string | null {
  const headers = event.$workers?.event?.request?.headers ?? {};
  return headers['cf-connecting-ip'] ?? headers['x-real-ip'] ?? null;
}

/**
 * The fields the admin page shows for one logged request. Everything else in the
 * event stays here: other headers (Authorization, cookies), the full URL with its
 * query (tokens, OAuth codes), postal code, coordinates and TLS fingerprints.
 */
function toLoggedRequest(event: TelemetryEvent, matchedBy: 'install' | 'network') {
  const request = event.$workers?.event?.request;
  const cf = request?.cf ?? {};
  const userAgent = request?.headers?.['user-agent'] ?? '';
  const cfText = (key: string) => (typeof cf[key] === 'string' && cf[key] ? (cf[key] as string) : null);
  let path: string | null = null;

  try {
    path = request?.url ? new URL(request.url).pathname : null;
  } catch {
    path = null;
  }

  return {
    id: event.$metadata?.id ?? null,
    at: telemetryEventTime(event),
    method: request?.method ?? null,
    path,
    status: event.$workers?.event?.response?.status ?? null,
    outcome: event.$workers?.outcome ?? null,
    durationMs: typeof event.$workers?.wallTimeMs === 'number' ? event.$workers.wallTimeMs : null,
    ip: telemetryEventIp(event),
    country: cfText('country'),
    region: cfText('region'),
    city: cfText('city'),
    network: cfText('asOrganization'),
    browser: inferBrowserFamily(userAgent),
    platform: inferPlatform(userAgent),
    obsVersion: userAgent.match(/\bOBS\/([\d.]+)/)?.[1] ?? null,
    matchedBy,
  };
}

/**
 * Admin-only: an install's requests in Cloudflare's request logs (about 1% of requests
 * are logged, kept 7 days). Matched two ways: heartbeats carrying `?install=<id>`, and
 * any request whose hashed network block equals one this install was seen on. Nothing
 * is stored; the logs are read when asked and only a few fields are returned.
 */
async function handleAnalyticsUserRequests(request: Request, env: Env): Promise<Response> {
  const headers = buildAnalyticsCorsHeaders();
  headers.set('Cache-Control', 'no-store');
  const db = getAnalyticsDb(env);

  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers });
  }

  const access = await getAnalyticsAccess(request, env);

  if (!access.ok) {
    return jsonResponse({ error: access.error }, headers, access.status);
  }

  if (!env.CF_OBSERVABILITY_TOKEN?.trim() || !env.CF_ACCOUNT_ID?.trim()) {
    return jsonResponse(
      { error: 'Cloudflare logs are not set up: add the CF_OBSERVABILITY_TOKEN secret to the worker.' },
      headers,
      503,
    );
  }

  const params = new URL(request.url).searchParams;
  // An install ID, or for overlays without one (Globe links) the Twitch channel.
  const installId = getPresenceId(params.get('install'), 128);
  const channelRaw = params.get('channel')?.trim().toLowerCase() ?? '';
  const channel = !installId && /^[a-z0-9_]{1,25}$/.test(channelRaw) ? channelRaw : null;

  if (!installId && !channel) {
    return jsonResponse({ error: 'Missing or invalid install or channel.' }, headers, 400);
  }

  const urlParam: [string, string] = installId ? ['install', installId] : ['channel', channel!];

  const hours = getInteger(params.get('hours'), LOGGED_REQUESTS_DEFAULT_HOURS, 1, LOGGED_REQUESTS_MAX_HOURS);
  const to = Date.now();
  const from = to - hours * 3_600_000;

  try {
    // The network keys this install was seen on in the window (they change monthly).
    const networkKeys = new Set<string>();

    if (db) {
      await ensureAnalyticsSettingColumns(db, await getAnalyticsTableColumns(db));
      await ensureOverlayPresenceSchema(db);
      // Analytics events carry install IDs only; live overlay rows carry the channel too.
      const [events, presence] = await db.batch<{ network_key: string | null }>([
        db
          .prepare(
            'SELECT DISTINCT network_key FROM analytics_events WHERE install_id = ? AND recorded_at >= ? AND network_key IS NOT NULL',
          )
          .bind(installId ?? '', from),
        db
          .prepare(
            installId
              ? 'SELECT DISTINCT network_key FROM overlay_presence WHERE install_id = ? AND network_key IS NOT NULL'
              : 'SELECT DISTINCT network_key FROM overlay_presence WHERE channel = ? AND install_id IS NULL AND network_key IS NOT NULL',
          )
          .bind(installId ?? channel),
      ]);

      for (const row of [...(events.results ?? []), ...(presence.results ?? [])]) {
        if (row.network_key) networkKeys.add(row.network_key);
      }
    }

    const found = new Map<string, ReturnType<typeof toLoggedRequest>>();
    const add = (event: TelemetryEvent, matchedBy: 'install' | 'network') => {
      const key = event.$metadata?.id ?? `${telemetryEventTime(event)}:${telemetryEventIp(event)}`;
      if (!found.has(key)) found.set(key, toLoggedRequest(event, matchedBy));
    };

    // 1. Exact: heartbeats that carry this install (or channel) in their URL. "includes" also
    // matches longer values (channel=dj_k in channel=dj_kueb), so check the parameter here.
    const exact = await queryTelemetryEvents(env, from, to, [
      {
        kind: 'filter',
        key: '$workers.event.request.url',
        type: 'string',
        operation: 'includes',
        value: `${urlParam[0]}=${encodeURIComponent(urlParam[1])}`,
      },
    ]);
    for (const event of exact) {
      try {
        const requestUrl = new URL(event.$workers?.event?.request?.url ?? '');
        if (requestUrl.searchParams.get(urlParam[0]) === urlParam[1]) add(event, 'install');
      } catch {
        // Not a URL: skip.
      }
    }

    // 2. By network: recent requests, hashed here the same way the install's were.
    let scanned = 0;
    let complete = true;

    if (networkKeys.size && env.NETWORK_HASH_SECRET?.trim()) {
      const hashes = new Map<string, Promise<string | null>>();
      let offset: string | undefined;

      for (let page = 0; page < LOGGED_REQUESTS_MAX_PAGES; page += 1) {
        const events = await queryTelemetryEvents(env, from, to, [], offset);
        scanned += events.length;

        for (const event of events) {
          const ip = telemetryEventIp(event);
          const at = telemetryEventTime(event);
          const prefix = ip ? getIpNetworkPrefix(ip) : null;
          if (!ip || !prefix) continue;

          const cacheKey = `${new Date(at).toISOString().slice(0, 7)}|${prefix}`;
          if (!hashes.has(cacheKey)) hashes.set(cacheKey, hashNetworkOfIp(ip, env, at));
          const hash = await hashes.get(cacheKey)!;
          if (hash && networkKeys.has(hash)) add(event, 'network');
        }

        offset = events.at(-1)?.$metadata?.id;
        if (events.length < LOGGED_REQUESTS_PAGE_SIZE || !offset) break;
        if (page === LOGGED_REQUESTS_MAX_PAGES - 1) complete = false;
      }
    }

    const requests = [...found.values()]
      .sort((a, b) => b.at - a.at)
      .slice(0, LOGGED_REQUESTS_MAX_RESULTS);

    return jsonResponse(
      {
        generatedAt: to,
        hours,
        installId,
        channel,
        networkKeys: networkKeys.size,
        scanned,
        // False when there were more logged requests in the window than were read.
        complete,
        requests,
      },
      headers,
    );
  } catch (error) {
    const status = (error as { status?: number }).status;
    return jsonResponse(
      { error: error instanceof Error ? error.message : 'Unable to read Cloudflare logs.' },
      headers,
      status === 429 ? 429 : 502,
    );
  }
}

async function handleAnalyticsSummary(
  request: Request,
  env: Env,
): Promise<Response> {
  const headers = buildAnalyticsCorsHeaders();
  const analyticsDb = getAnalyticsDb(env);

  if (request.method !== 'GET') {
    return new Response('Method not allowed', {
      status: 405,
      headers,
    });
  }

  if (!analyticsDb) {
    return jsonResponse(
      {
        enabled: false,
        error: 'Analytics storage is not configured.',
      },
      headers,
      503,
    );
  }

  const access = await getAnalyticsAccess(request, env);

  if (!access.ok) {
    return jsonResponse({ error: access.error }, headers, access.status);
  }

  const url = new URL(request.url);
  const windowDays = getInteger(url.searchParams.get('days'), 30, 1, 365);
  const since = Date.now() - windowDays * 86_400_000;

  try {
    const analyticsColumns = await getAnalyticsTableColumns(analyticsDb);
    const totals = await analyticsDb
      .prepare(
        `
          SELECT
            COUNT(DISTINCT install_id) AS unique_users,
            COUNT(
              DISTINCT CASE
                WHEN event_type IN ('settings_opened', 'overlay_link_copied')
                THEN install_id
              END
            ) AS settings_users,
            COUNT(
              DISTINCT CASE
                WHEN event_type = 'overlay_loaded'
                THEN install_id
              END
            ) AS overlay_users,
            SUM(CASE WHEN event_type = 'settings_opened' THEN 1 ELSE 0 END) AS settings_views,
            SUM(CASE WHEN event_type = 'overlay_link_copied' THEN 1 ELSE 0 END) AS overlay_link_copies,
            SUM(CASE WHEN event_type = 'overlay_loaded' THEN 1 ELSE 0 END) AS overlay_loads
          FROM analytics_events
          WHERE recorded_at >= ?
        `,
      )
      .bind(since)
      .first<Record<string, unknown>>();
    const dailyResult = await analyticsDb
      .prepare(
        `
          SELECT
            strftime('%Y-%m-%d', recorded_at / 1000, 'unixepoch') AS day,
            COUNT(DISTINCT install_id) AS unique_users,
            SUM(CASE WHEN event_type = 'overlay_loaded' THEN 1 ELSE 0 END) AS overlay_loads,
            SUM(CASE WHEN event_type = 'overlay_link_copied' THEN 1 ELSE 0 END) AS overlay_link_copies
          FROM analytics_events
          WHERE recorded_at >= ?
          GROUP BY day
          ORDER BY day DESC
        `,
      )
      .bind(since)
      .all<Record<string, unknown>>();
    const pathResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'pathname',
      since,
    );
    const modeResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'mode',
      since,
    );
    const styleResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'style',
      since,
    );
    const layoutResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'layout',
      since,
    );
    const refreshResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'refresh_seconds',
      since,
    );
    const playoffsResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'playoffs_only',
      since,
    );
    const clockResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'show_clock',
      since,
    );
    const teamCountResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'team_count',
      since,
    );
    const teamsResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'teams_key',
      since,
    );
    const countryResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'country',
      since,
    );
    const regionResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'region',
      since,
    );
    const cityResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'city',
      since,
    );
    const timezoneResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'timezone',
      since,
    );
    const networkResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'as_organization',
      since,
    );
    const browserResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'browser_family',
      since,
    );
    const platformResult = await fetchOptionalAnalyticsBreakdown(
      analyticsDb,
      analyticsColumns,
      'platform',
      since,
    );

    let live: LiveOverlaySummary | null = null;

    try {
      live = await fetchLiveOverlaySummary(analyticsDb);
    } catch {
      live = null;
    }

    return jsonResponse(
      {
        enabled: true,
        windowDays,
        live,
        totals: {
          overlayLoads: getCount(totals?.overlay_loads),
          overlayUsers: getCount(totals?.overlay_users),
          overlayLinkCopies: getCount(totals?.overlay_link_copies),
          settingsUsers: getCount(totals?.settings_users),
          settingsViews: getCount(totals?.settings_views),
          uniqueUsers: getCount(totals?.unique_users),
        },
        daily: (dailyResult.results ?? []).map((row) => ({
          day: typeof row.day === 'string' ? row.day : 'unknown',
          overlayLinkCopies: getCount(row.overlay_link_copies),
          overlayLoads: getCount(row.overlay_loads),
          uniqueUsers: getCount(row.unique_users),
        })),
        settings: {
          layout: layoutResult,
          mode: modeResult,
          paths: pathResult,
          playoffsOnly: playoffsResult,
          refreshSeconds: refreshResult,
          showClock: clockResult,
          style: styleResult,
          teamCount: teamCountResult,
          teams: teamsResult,
        },
        audience: {
          browsers: browserResult,
          cities: cityResult,
          countries: countryResult,
          networks: networkResult,
          platforms: platformResult,
          regions: regionResult,
          timezones: timezoneResult,
        },
      },
      headers,
    );
  } catch {
    return jsonResponse(
      {
        error: 'Analytics summary failed.',
      },
      headers,
      500,
    );
  }
}

async function ensureGlobeSchema(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS globe_profiles (
        twitch_user_id TEXT PRIMARY KEY NOT NULL,
        channel TEXT UNIQUE NOT NULL,
        config_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS globe_geocode_cache (
        query_key TEXT PRIMARY KEY,
        query TEXT NOT NULL,
        display_location TEXT NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        country TEXT,
        region TEXT,
        created_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS globe_checkins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        viewer_key TEXT NOT NULL,
        viewer_name TEXT NOT NULL,
        location_query TEXT NOT NULL,
        display_location TEXT NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        country TEXT,
        region TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(session_id, viewer_key)
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_globe_checkins_session_updated
      ON globe_checkins(session_id, updated_at DESC)
    `),
  ]);
}

interface SavedGlobeConfig {
  channel: string;
  sessionId: string;
  rotationSpeed: number;
  animateCheckIns: boolean;
  zoomAnimation: boolean;
  showLabels: boolean;
  transparent: boolean;
  globeColor: string;
}

function parseSavedGlobeConfig(value: unknown, channel: string): SavedGlobeConfig | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const config = value as Record<string, unknown>;
  if (
    typeof config.animateCheckIns !== 'boolean' ||
    (config.zoomAnimation !== undefined && typeof config.zoomAnimation !== 'boolean') ||
    typeof config.showLabels !== 'boolean' ||
    typeof config.transparent !== 'boolean' ||
    typeof config.globeColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(config.globeColor)
  ) return null;
  return {
    channel, sessionId: channel, rotationSpeed: 1 / 15,
    animateCheckIns: config.animateCheckIns, showLabels: config.showLabels,
    zoomAnimation: config.zoomAnimation === true,
    transparent: config.transparent, globeColor: config.globeColor.toLowerCase(),
  };
}

async function handleGlobeProfile(request: Request, env: Env): Promise<Response> {
  const headers = sharedTwitchCors(request, env, buildGlobeCorsHeaders());
  headers.set('Cache-Control', 'no-store');
  const channel = new URL(request.url).pathname.split('/').at(-1)?.toLowerCase() ?? '';
  if (!/^[a-z0-9_]+$/.test(channel)) {
    return jsonResponse({ error: 'Invalid Twitch channel.' }, headers, 400);
  }
  if (!['GET', 'PUT'].includes(request.method)) {
    return jsonResponse({ error: 'Method not allowed.' }, headers, 405);
  }
  const db = getAnalyticsDb(env);
  if (!db) return jsonResponse({ error: 'Profile storage is not configured.' }, headers, 503);

  try {
    if (request.method === 'GET') {
      await ensureGlobeSchema(db);
      const row = await db.prepare('SELECT config_json, updated_at FROM globe_profiles WHERE channel = ?')
        .bind(channel).first<{ config_json: string; updated_at: number }>();
      if (!row) return jsonResponse({ error: 'Profile not found.' }, headers, 404);
      const config = parseSavedGlobeConfig(JSON.parse(row.config_json), channel);
      return config
        ? jsonResponse({ config, updatedAt: row.updated_at }, headers)
        : jsonResponse({ error: 'Saved globe settings are invalid.' }, headers, 500);
    }

    const authorization = request.headers.get('Authorization');
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (!token) return jsonResponse({ error: 'Twitch sign-in is required.' }, headers, 401);
    let identity: TwitchValidationResponse;
    try { identity = await validateTwitchToken(token); }
    catch { return jsonResponse({ error: 'Twitch sign-in has expired.' }, headers, 401); }
    const clientId = env.TWITCH_CLIENT_ID?.trim() || '6vii4ube47seid33yqelo7gdh3cxz9';
    if (
      identity.client_id !== clientId || !identity.user_id ||
      typeof identity.login !== 'string' || identity.login.toLowerCase() !== channel ||
      !Number.isFinite(identity.expires_in) || identity.expires_in <= 0
    ) return jsonResponse({ error: 'Only the channel owner can save these settings.' }, headers, 403);

    let payload: { config?: unknown };
    try {
      payload = await request.json() as { config?: unknown };
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload.' }, headers, 400);
    }
    const config = parseSavedGlobeConfig(payload?.config, channel);
    if (!config) return jsonResponse({ error: 'Invalid globe settings.' }, headers, 400);
    await ensureGlobeSchema(db);
    const updatedAt = Date.now();
    await db.prepare(`
      INSERT INTO globe_profiles (twitch_user_id, channel, config_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(twitch_user_id) DO UPDATE SET
        channel = excluded.channel, config_json = excluded.config_json, updated_at = excluded.updated_at
    `).bind(identity.user_id, channel, JSON.stringify(config), updatedAt).run();
    return jsonResponse({ config, updatedAt }, headers);
  } catch {
    return jsonResponse({ error: 'Unable to access globe settings.' }, headers, 500);
  }
}

function normalizeGlobeInput(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized ? normalized.slice(0, maxLength) : null;
}

function normalizeGlobeSessionId(value: unknown): string | null {
  const normalized = normalizeGlobeInput(value, 128);

  if (!normalized || !/^[A-Za-z0-9._:-]+$/.test(normalized)) {
    return null;
  }

  return normalized;
}

function normalizeGlobeCacheKey(query: string): string {
  return query.trim().replace(/\s+/g, ' ').toLowerCase();
}

function mapGlobeCheckInRow(row: Record<string, unknown>): GlobeCheckInRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    viewerName: String(row.viewer_name),
    locationQuery: String(row.location_query),
    displayLocation: String(row.display_location),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    country: typeof row.country === 'string' ? row.country : undefined,
    region: typeof row.region === 'string' ? row.region : undefined,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

async function readCachedGlobeGeocode(
  db: D1Database,
  queryKey: string,
): Promise<GlobeGeocodeResult | null> {
  const row = await db
    .prepare(
      `
        SELECT display_location, latitude, longitude, country, region
        FROM globe_geocode_cache
        WHERE query_key = ?
      `,
    )
    .bind(queryKey)
    .first<Record<string, unknown>>();

  if (!row) {
    return null;
  }

  return {
    displayLocation: String(row.display_location),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    country: typeof row.country === 'string' ? row.country : null,
    region: typeof row.region === 'string' ? row.region : null,
  };
}

async function resolveGlobeLocation(
  db: D1Database,
  locationQuery: string,
): Promise<GlobeGeocodeResult | null> {
  const queryKey = normalizeGlobeCacheKey(locationQuery);
  const cachedResult = await readCachedGlobeGeocode(db, queryKey);

  if (cachedResult) {
    return cachedResult;
  }

  const searchUrl = new URL('https://nominatim.openstreetmap.org/search');
  searchUrl.searchParams.set('format', 'jsonv2');
  searchUrl.searchParams.set('addressdetails', '1');
  searchUrl.searchParams.set('limit', '1');
  searchUrl.searchParams.set('q', locationQuery);

  const response = await fetch(searchUrl.toString(), {
    headers: {
      Accept: 'application/json',
      'Accept-Language': 'en',
      'User-Agent': 'KeylightStreamTools/0.1 globe-checkin',
    },
  });

  if (!response.ok) {
    return null;
  }

  const results = (await response.json()) as NominatimSearchResult[];
  const result = Array.isArray(results) ? results[0] : null;
  const latitude = Number(result?.lat);
  const longitude = Number(result?.lon);

  if (!result?.display_name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }

  const address = result.address ?? {};
  const geocodeResult: GlobeGeocodeResult = {
    displayLocation: result.display_name.slice(0, 160),
    latitude,
    longitude,
    country: address.country?.slice(0, 80) ?? null,
    region:
      address.state?.slice(0, 80) ??
      address.province?.slice(0, 80) ??
      address.region?.slice(0, 80) ??
      address.county?.slice(0, 80) ??
      null,
  };

  await db
    .prepare(
      `
        INSERT OR REPLACE INTO globe_geocode_cache (
          query_key,
          query,
          display_location,
          latitude,
          longitude,
          country,
          region,
          created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
    )
    .bind(
      queryKey,
      locationQuery,
      geocodeResult.displayLocation,
      geocodeResult.latitude,
      geocodeResult.longitude,
      geocodeResult.country,
      geocodeResult.region,
      Date.now(),
    )
    .run();

  return geocodeResult;
}

async function fetchGlobeCheckIns(
  db: D1Database,
  sessionId: string,
): Promise<GlobeCheckInRecord[]> {
  const result = await db
    .prepare(
      `
        SELECT
          id,
          session_id,
          viewer_name,
          location_query,
          display_location,
          latitude,
          longitude,
          country,
          region,
          created_at,
          updated_at
        FROM globe_checkins
        WHERE session_id = ?
        ORDER BY updated_at DESC
        LIMIT 250
      `,
    )
    .bind(sessionId)
    .all<Record<string, unknown>>();

  return (result.results ?? []).map(mapGlobeCheckInRow);
}

async function handleGlobeCheckIns(
  request: Request,
  env: Env,
): Promise<Response> {
  const headers = buildGlobeCorsHeaders();
  const db = getAnalyticsDb(env);

  if (!db) {
    return jsonResponse({ error: 'D1 database is not configured.' }, headers, 503);
  }

  await ensureGlobeSchema(db);

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const sessionId = normalizeGlobeSessionId(url.searchParams.get('session'));

    if (!sessionId) {
      return jsonResponse({ error: 'Missing or invalid session.' }, headers, 400);
    }

    return jsonResponse(
      { checkIns: await fetchGlobeCheckIns(db, sessionId) },
      headers,
    );
  }

  if (request.method === 'DELETE') {
    let payload: GlobeCheckInPayload;

    try {
      payload = (await request.json()) as GlobeCheckInPayload;
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload.' }, headers, 400);
    }

    const sessionId = normalizeGlobeSessionId(payload.sessionId);
    const viewerName = normalizeGlobeInput(payload.viewerName, 48);

    if (!sessionId || !viewerName) {
      return jsonResponse({ error: 'Invalid check-in payload.' }, headers, 400);
    }

    await db
      .prepare(
        'DELETE FROM globe_checkins WHERE session_id = ? AND viewer_key = ?',
      )
      .bind(sessionId, viewerName.toLowerCase())
      .run();

    return jsonResponse({ ok: true }, headers);
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, headers, 405);
  }

  let payload: GlobeCheckInPayload;

  try {
    payload = (await request.json()) as GlobeCheckInPayload;
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload.' }, headers, 400);
  }

  const sessionId = normalizeGlobeSessionId(payload.sessionId);
  const viewerName = normalizeGlobeInput(payload.viewerName, 48);
  const locationQuery = normalizeGlobeInput(payload.locationQuery, 120);

  if (!sessionId || !viewerName || !locationQuery) {
    return jsonResponse({ error: 'Invalid check-in payload.' }, headers, 400);
  }

  const geocodeResult = await resolveGlobeLocation(db, locationQuery);

  if (!geocodeResult) {
    return jsonResponse({ error: 'Location not found.' }, headers, 404);
  }

  const now = Date.now();
  const viewerKey = viewerName.toLowerCase();

  await db
    .prepare(
      `
        INSERT INTO globe_checkins (
          session_id,
          viewer_key,
          viewer_name,
          location_query,
          display_location,
          latitude,
          longitude,
          country,
          region,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, viewer_key) DO UPDATE SET
          viewer_name = excluded.viewer_name,
          location_query = excluded.location_query,
          display_location = excluded.display_location,
          latitude = excluded.latitude,
          longitude = excluded.longitude,
          country = excluded.country,
          region = excluded.region,
          updated_at = excluded.updated_at
      `,
    )
    .bind(
      sessionId,
      viewerKey,
      viewerName,
      locationQuery,
      geocodeResult.displayLocation,
      geocodeResult.latitude,
      geocodeResult.longitude,
      geocodeResult.country,
      geocodeResult.region,
      now,
      now,
    )
    .run();

  const checkIns = await fetchGlobeCheckIns(db, sessionId);
  const checkIn = checkIns.find(
    (record) => record.viewerName.toLowerCase() === viewerKey,
  );

  return jsonResponse({ checkIn: checkIn ?? null }, headers);
}

async function handleClearGlobeSession(
  request: Request,
  env: Env,
): Promise<Response> {
  const headers = buildGlobeCorsHeaders();

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, headers, 405);
  }

  const db = getAnalyticsDb(env);

  if (!db) {
    return jsonResponse({ error: 'D1 database is not configured.' }, headers, 503);
  }

  const url = new URL(request.url);
  const sessionId = normalizeGlobeSessionId(
    decodeURIComponent(url.pathname.split('/').at(-2) ?? ''),
  );

  if (!sessionId) {
    return jsonResponse({ error: 'Missing or invalid session.' }, headers, 400);
  }

  await ensureGlobeSchema(db);
  await db
    .prepare('DELETE FROM globe_checkins WHERE session_id = ?')
    .bind(sessionId)
    .run();

  return jsonResponse({ ok: true }, headers);
}

async function proxyRequest(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  let pathname = url.pathname.replace(/^\/api/, '');

  if (pathname.startsWith('/soccer/')) {
    if (
      !pathname.startsWith('/soccer/score/') &&
      !pathname.startsWith('/soccer/schedule/')
    ) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: buildPublicCorsHeaders(),
      });
    }

    return buildSoccerProxyResponse(env, ctx, pathname);
  }

  const footballMatch = pathname.match(/^\/(nfl|ncaaf|ufl)\/(score|schedule)\/[^/]+$/);

  if (footballMatch || /^\/(?:nfl|ncaaf|ufl)\//.test(pathname)) {
    if (!footballMatch || !isFootballSport(footballMatch[1])) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: buildPublicCorsHeaders(),
      });
    }

    return buildFootballProxyResponse(ctx, pathname, footballMatch[1], footballMatch[2] === 'schedule');
  }

  if (pathname.startsWith('/nhl/')) {
    pathname = pathname.replace(/^\/nhl/, '');
  }

  const pregameMatch = pathname.match(/^\/pregame\/(\d{6,12})$/);
  if (pregameMatch) {
    return handleNhlPregame(pregameMatch[1], env, ctx);
  }

  const penaltiesMatch = pathname.match(/^\/penalties\/(\d{6,12})$/);
  if (penaltiesMatch) {
    return handleNhlPenalties(penaltiesMatch[1], ctx);
  }

  if (!pathname.startsWith('/score/') && !pathname.startsWith('/schedule/')) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: buildPublicCorsHeaders(),
    });
  }

  const upstreamUrl = `${NHL_API_BASE}${pathname}${url.search}`;
  const cache = caches.default;
  const cacheKey = new Request(upstreamUrl, { method: 'GET' });
  const staleKey = new Request(`${upstreamUrl}${url.search ? '&' : '?'}__stale=1`, { method: 'GET' });
  const cooldownKey = new Request(`${upstreamUrl}${url.search ? '&' : '?'}__cooldown=1`, { method: 'GET' });
  const strikesKey = new Request(`${upstreamUrl}${url.search ? '&' : '?'}__strikes=1`, { method: 'GET' });
  const cached = await cache.match(cacheKey);

  if (cached) {
    const headers = mergeProxyHeaders(cached, pathname);
    headers.set('X-Proxy-Cache', 'HIT');
    return new Response(cached.body, { status: cached.status, headers });
  }

  // The NHL API rate-limits shared Worker egress (Cloudflare error 1015).
  // While cooling down, or when upstream fails, serve a recent copy another data
  // center fetched (shared through D1), else this location's last good copy.
  const serveStale = async (): Promise<Response | null> => {
    const shared = await readSharedUpstream(getAnalyticsDb(env), upstreamUrl);
    if (shared && Date.now() - shared.fetchedAt < SHARED_UPSTREAM_FRESH_MS) {
      const headers = mergeProxyHeaders(new Response(), pathname);
      headers.set('Content-Type', 'application/json; charset=utf-8');
      headers.set('X-Proxy-Cache', 'SHARED');
      headers.set('Cache-Control', `public, max-age=${SHARED_UPSTREAM_REUSE_SECONDS}`);
      // Reuse it here for a few seconds instead of reading D1 on every request.
      ctx.waitUntil(cache.put(cacheKey, new Response(shared.body, { status: 200, headers: new Headers(headers) })));
      return new Response(shared.body, { status: 200, headers });
    }
    const stale = await cache.match(staleKey);
    if (!stale) return null;
    const body = await stale.arrayBuffer();
    const headers = mergeProxyHeaders(stale, pathname);
    headers.set('X-Upstream-Stale', '1');
    headers.set('X-Proxy-Cache', 'STALE');
    headers.set('Cache-Control', `public, max-age=${SHARED_UPSTREAM_REUSE_SECONDS}`);
    ctx.waitUntil(cache.put(cacheKey, new Response(body, { status: 200, headers: new Headers(headers) })));
    return new Response(body, { status: 200, headers });
  };

  if (await cache.match(cooldownKey)) {
    return (await serveStale()) ?? upstreamUnavailable(pathname);
  }

  // "/score/now" answers with a redirect to "/score/<date>": two NHL requests per call.
  // Remember where it points for a few minutes and ask for the dated URL directly.
  const redirectKey = new Request(`${upstreamUrl}${url.search ? '&' : '?'}__redirect=1`, { method: 'GET' });
  const rememberedTarget = /\/now$/.test(pathname) ? await (await cache.match(redirectKey))?.text() : undefined;
  const fetchUrl = rememberedTarget?.startsWith(`${NHL_API_BASE}/`) ? rememberedTarget : upstreamUrl;

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(fetchUrl, {
      headers: {
        Accept: 'application/json',
      },
      cf: {
        cacheEverything: true,
        cacheTtlByStatus: { '200-299': buildCacheTtl(pathname), '300-599': 0 },
      },
    });
    countRequest('upstream:nhl', getUpstreamOutcome(upstreamResponse.status));
    if (
      upstreamResponse.ok &&
      fetchUrl === upstreamUrl &&
      upstreamResponse.url &&
      upstreamResponse.url !== upstreamUrl &&
      upstreamResponse.url.startsWith(`${NHL_API_BASE}/`)
    ) {
      ctx.waitUntil(
        cache.put(redirectKey, new Response(upstreamResponse.url, { headers: { 'Cache-Control': 'public, max-age=300' } })),
      );
    }
  } catch {
    upstreamResponse = new Response(null, { status: 502 });
    countRequest('upstream:nhl', 'network');
  }

  if (!upstreamResponse.ok) {
    if (upstreamResponse.status === 429 || upstreamResponse.status >= 500) {
      const previousStrikes = Number(await (await cache.match(strikesKey))?.text()) || 0;
      const strikes = previousStrikes + 1;
      const cooldownSeconds = Math.min(
        UPSTREAM_COOLDOWN_MAX_SECONDS,
        UPSTREAM_COOLDOWN_SECONDS * 2 ** (strikes - 1),
      );
      await Promise.all([
        cache.put(
          cooldownKey,
          new Response(String(cooldownSeconds), { headers: { 'Cache-Control': `public, max-age=${cooldownSeconds}` } }),
        ),
        cache.put(
          strikesKey,
          new Response(String(strikes), {
            headers: { 'Cache-Control': `public, max-age=${UPSTREAM_STRIKE_MEMORY_SECONDS}` },
          }),
        ),
      ]);
    }
    const stale = await serveStale();
    if (stale) return stale;
    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: mergeProxyHeaders(upstreamResponse, pathname),
    });
  }

  const body = await upstreamResponse.arrayBuffer();
  const proxiedResponse = new Response(body, {
    status: upstreamResponse.status,
    headers: mergeProxyHeaders(upstreamResponse, pathname),
  });
  proxiedResponse.headers.set('X-Proxy-Cache', 'MISS');
  const staleHeaders = mergeProxyHeaders(upstreamResponse, pathname);
  staleHeaders.set('Cache-Control', `public, max-age=${STALE_FALLBACK_SECONDS}`);

  await Promise.all([
    cache.put(cacheKey, proxiedResponse.clone()),
    cache.put(staleKey, new Response(body, { status: 200, headers: staleHeaders })),
    // A good answer ends the backoff.
    cache.delete(strikesKey),
  ]);
  ctx.waitUntil(writeSharedUpstream(getAnalyticsDb(env), upstreamUrl, body, Date.now()));

  return proxiedResponse;
}

// Score/schedule answers shared between data centers: the NHL refuses some Cloudflare
// locations (429) at game time while others get through.
const SHARED_UPSTREAM_FRESH_MS = 90_000;
const SHARED_UPSTREAM_REUSE_SECONDS = 10;
// At most one D1 write per URL this often, whatever the number of locations.
const SHARED_UPSTREAM_WRITE_EVERY_MS = 30_000;
let sharedUpstreamReady = false;
// Per isolate: skip the D1 call entirely when this isolate wrote the URL recently.
const sharedUpstreamLastWrite = new Map<string, number>();

async function ensureSharedUpstream(db: D1Database): Promise<void> {
  if (sharedUpstreamReady) return;
  await db
    .prepare('CREATE TABLE IF NOT EXISTS upstream_share (url TEXT PRIMARY KEY, body TEXT NOT NULL, fetched_at INTEGER NOT NULL)')
    .run();
  sharedUpstreamReady = true;
}

async function readSharedUpstream(db: D1Database | null, url: string): Promise<{ body: string; fetchedAt: number } | null> {
  if (!db) return null;
  try {
    await ensureSharedUpstream(db);
    const row = await db
      .prepare('SELECT body, fetched_at FROM upstream_share WHERE url = ?')
      .bind(url)
      .first<{ body: string; fetched_at: number }>();
    return row ? { body: row.body, fetchedAt: Number(row.fetched_at) } : null;
  } catch {
    return null;
  }
}

async function writeSharedUpstream(db: D1Database | null, url: string, body: ArrayBuffer, now: number): Promise<void> {
  if (!db) return;
  if (now - (sharedUpstreamLastWrite.get(url) ?? 0) < SHARED_UPSTREAM_WRITE_EVERY_MS) return;
  sharedUpstreamLastWrite.set(url, now);
  try {
    await ensureSharedUpstream(db);
    await db
      .prepare(
        `INSERT INTO upstream_share (url, body, fetched_at) VALUES (?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at
         WHERE upstream_share.fetched_at < excluded.fetched_at - ?`,
      )
      .bind(url, new TextDecoder().decode(body), now, SHARED_UPSTREAM_WRITE_EVERY_MS)
      .run();
  } catch {
    // This location's own cache still has it.
  }
}

const PENALTIES_CACHE_SECONDS = 15;

interface LandingPenaltyPerson {
  firstName?: { default?: string };
  lastName?: { default?: string };
  sweaterNumber?: number;
}

function summarizePenaltyPerson(person: LandingPenaltyPerson | undefined) {
  const lastName = person?.lastName?.default;
  if (!lastName) return null;
  const firstName = person?.firstName?.default ?? '';
  return {
    name: firstName ? `${firstName.charAt(0)}. ${lastName}` : lastName,
    number: typeof person?.sweaterNumber === 'number' ? person.sweaterNumber : null,
  };
}

/**
 * Trimmed penalty list for one NHL game, read from the gamecenter landing feed.
 * The overlay asks for it only when a power play starts, and it is cached briefly
 * per data center, so it adds roughly one NHL call per penalty.
 */
async function handleNhlPenalties(gameId: string, ctx: ExecutionContext): Promise<Response> {
  const headers = buildPublicCorsHeaders();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', `public, max-age=${PENALTIES_CACHE_SECONDS}`);
  const cache = caches.default;
  const cacheKey = new Request(`${NHL_API_BASE}/gamecenter/${gameId}/landing?__penalties=1`, { method: 'GET' });
  const cached = await cache.match(cacheKey);

  if (cached) {
    headers.set('X-Proxy-Cache', 'HIT');
    return new Response(cached.body, { status: 200, headers });
  }

  let landing: {
    summary?: {
      penalties?: Array<{
        periodDescriptor?: { number?: number; periodType?: string };
        penalties?: Array<{
          timeInPeriod?: string;
          type?: string;
          duration?: number;
          descKey?: string;
          teamAbbrev?: { default?: string };
          committedByPlayer?: LandingPenaltyPerson;
          drawnBy?: LandingPenaltyPerson;
          servedBy?: { default?: string };
        }>;
      }>;
    };
  };

  try {
    const upstream = await fetch(`${NHL_API_BASE}/gamecenter/${gameId}/landing`, {
      headers: { Accept: 'application/json' },
      cf: {
        cacheEverything: true,
        cacheTtlByStatus: { '200-299': PENALTIES_CACHE_SECONDS, '300-599': 0 },
      },
    });
    countRequest('upstream:nhl-gamecenter', getUpstreamOutcome(upstream.status));
    if (!upstream.ok) {
      return new Response(JSON.stringify({ error: 'NHL data temporarily unavailable', upstreamStatus: upstream.status }), {
        status: upstream.status === 404 ? 404 : 503,
        headers,
      });
    }
    landing = await upstream.json();
  } catch (error) {
    countRequest('upstream:nhl-gamecenter', 'network');
    const detail = error instanceof Error ? error.message : 'network error';
    return new Response(JSON.stringify({ error: 'NHL data temporarily unavailable', detail }), { status: 503, headers });
  }

  const penalties = (landing.summary?.penalties ?? []).flatMap((period) =>
    (period.penalties ?? []).map((penalty) => ({
      period: period.periodDescriptor?.number ?? null,
      periodType: period.periodDescriptor?.periodType ?? null,
      timeInPeriod: penalty.timeInPeriod ?? null,
      type: penalty.type ?? null,
      duration: typeof penalty.duration === 'number' ? penalty.duration : null,
      desc: penalty.descKey ?? null,
      team: penalty.teamAbbrev?.default ?? null,
      player: summarizePenaltyPerson(penalty.committedByPlayer),
      drawnBy: summarizePenaltyPerson(penalty.drawnBy),
      servedBy: penalty.servedBy?.default ?? null,
    })),
  );
  const body = JSON.stringify({ gameId: Number(gameId), penalties });
  ctx.waitUntil(cache.put(cacheKey, new Response(body, { headers })));
  headers.set('X-Proxy-Cache', 'MISS');
  return new Response(body, { status: 200, headers });
}

const PREGAME_CACHE_SECONDS = 600;
// Matchup numbers barely move on game day: keep the last good copy to fall back on
// when the NHL refuses (it rate-limits hard right at puck time).
const PREGAME_STALE_SECONDS = 12 * 3600;

interface RightRailTeamStats {
  ppPctg?: number;
  pkPctg?: number;
  faceoffWinningPctg?: number;
  goalsForPerGamePlayed?: number;
  goalsAgainstPerGamePlayed?: number;
  ppPctgRank?: number;
  pkPctgRank?: number;
  goalsForPerGamePlayedRank?: number;
  goalsAgainstPerGamePlayedRank?: number;
}

interface RightRailLast10 {
  record?: string;
  streakType?: string;
  streak?: number;
}

interface LandingLeader {
  playerId?: number;
  name?: { default?: string };
  lastName?: { default?: string };
  sweaterNumber?: number;
  headshot?: string;
  value?: number;
}

interface LandingGoalieLeader extends LandingLeader {
  gamesPlayed?: number;
  record?: string;
  gaa?: number;
  savePctg?: number;
}

interface LandingSeasonSkater {
  playerId?: number;
  teamId?: number;
  sweaterNumber?: number;
  name?: { default?: string };
  goals?: number;
  assists?: number;
  points?: number;
}

/**
 * Pregame matchup numbers for the "starting soon" carousel: last 10, streak, season
 * series, special teams, goals for/against and the hottest skater over the last 5.
 * Read from the NHL right-rail and landing feeds, cached 10 minutes per data center.
 */
let pregameTableReady = false;

/**
 * The last good pregame body per game, shared by every data center. The NHL rate-limits
 * its game feeds from busy Cloudflare locations at puck time; one good answer anywhere
 * then serves them all. One row per game: a lookup reads one row.
 */
async function readSharedPregame(db: D1Database | null, gameId: number): Promise<{ body: string; updatedAt: number } | null> {
  if (!db) return null;
  try {
    if (!pregameTableReady) {
      await db
        .prepare('CREATE TABLE IF NOT EXISTS pregame_cache (game_id INTEGER PRIMARY KEY, body TEXT NOT NULL, updated_at INTEGER NOT NULL)')
        .run();
      pregameTableReady = true;
    }
    const row = await db
      .prepare('SELECT body, updated_at FROM pregame_cache WHERE game_id = ?')
      .bind(gameId)
      .first<{ body: string; updated_at: number }>();
    return row ? { body: row.body, updatedAt: Number(row.updated_at) } : null;
  } catch {
    return null;
  }
}

async function writeSharedPregame(db: D1Database | null, gameId: number, body: string, now: number): Promise<void> {
  if (!db) return;
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO pregame_cache (game_id, body, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(game_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
        )
        .bind(gameId, body, now),
      // Games from more than two days ago are done with.
      db.prepare('DELETE FROM pregame_cache WHERE updated_at < ?').bind(now - 2 * 86_400_000),
    ]);
  } catch {
    // The per-location cache still has it.
  }
}

async function handleNhlPregame(gameId: string, env: Env, ctx: ExecutionContext): Promise<Response> {
  const headers = buildPublicCorsHeaders();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', `public, max-age=${PREGAME_CACHE_SECONDS}`);
  const cache = caches.default;
  const cacheKey = new Request(`${NHL_API_BASE}/gamecenter/${gameId}/right-rail?__pregame=2`, { method: 'GET' });
  const staleKey = new Request(`${NHL_API_BASE}/gamecenter/${gameId}/right-rail?__pregame=stale2`, { method: 'GET' });
  const cached = await cache.match(cacheKey);

  if (cached) {
    headers.set('X-Proxy-Cache', 'HIT');
    return new Response(cached.body, { status: 200, headers });
  }

  // A fresh copy from another data center saves asking the NHL again.
  const db = getAnalyticsDb(env);
  const shared = await readSharedPregame(db, Number(gameId));
  if (shared && Date.now() - shared.updatedAt < PREGAME_CACHE_SECONDS * 1000) {
    ctx.waitUntil(cache.put(cacheKey, new Response(shared.body, { headers })));
    headers.set('X-Proxy-Cache', 'SHARED');
    return new Response(shared.body, { status: 200, headers });
  }

  // After a refusal, don't ask the NHL again from here for a minute: overlays retry,
  // and each retry would be another 429 that makes the rate limit worse.
  const cooldownKey = new Request(`${NHL_API_BASE}/gamecenter/${gameId}/right-rail?__pregame=cooldown`, { method: 'GET' });
  const coolingDown = Boolean(await cache.match(cooldownKey));

  const fetchFeed = async (feed: 'right-rail' | 'landing') => {
    if (coolingDown) throw new Error('NHL cooling down');
    const upstream = await fetch(`${NHL_API_BASE}/gamecenter/${gameId}/${feed}`, {
      headers: { Accept: 'application/json' },
      cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': PREGAME_CACHE_SECONDS, '300-599': 0 } },
    });
    countRequest('upstream:nhl-gamecenter', getUpstreamOutcome(upstream.status));
    if (upstream.status === 429 || upstream.status >= 500) {
      ctx.waitUntil(
        cache.put(cooldownKey, new Response('1', { headers: { 'Cache-Control': 'public, max-age=60' } })),
      );
    }
    if (!upstream.ok) throw new Error(`NHL ${feed} ${upstream.status}`);
    return upstream.json();
  };

  let rail: {
    seasonSeriesWins?: { awayTeamWins?: number; homeTeamWins?: number };
    last10Record?: { awayTeam?: RightRailLast10; homeTeam?: RightRailLast10 };
    teamSeasonStats?: { awayTeam?: RightRailTeamStats; homeTeam?: RightRailTeamStats };
  };
  let landing: {
    season?: number;
    awayTeam?: { id?: number; abbrev?: string };
    homeTeam?: { id?: number; abbrev?: string };
    matchup?: {
      skaterComparison?: {
        leaders?: Array<{ category?: string; awayLeader?: LandingLeader; homeLeader?: LandingLeader }>;
      };
      goalieComparison?: {
        awayTeam?: { leaders?: LandingGoalieLeader[] };
        homeTeam?: { leaders?: LandingGoalieLeader[] };
      };
      skaterSeasonStats?: { skaters?: LandingSeasonSkater[] };
    };
  } | null;

  try {
    const [railResult, landingResult] = await Promise.allSettled([fetchFeed('right-rail'), fetchFeed('landing')]);
    if (railResult.status === 'rejected') throw railResult.reason;
    rail = railResult.value;
    landing = landingResult.status === 'fulfilled' ? landingResult.value : null;
  } catch (error) {
    const stale = await cache.match(staleKey);
    if (stale) {
      headers.set('X-Proxy-Cache', 'STALE');
      headers.set('Cache-Control', 'public, max-age=60');
      return new Response(stale.body, { status: 200, headers });
    }
    if (shared) {
      headers.set('X-Proxy-Cache', 'SHARED-STALE');
      headers.set('Cache-Control', 'public, max-age=60');
      return new Response(shared.body, { status: 200, headers });
    }
    const detail = error instanceof Error ? error.message : 'network error';
    headers.set('Cache-Control', 'no-store');
    return new Response(JSON.stringify({ error: 'NHL data temporarily unavailable', detail }), { status: 503, headers });
  }

  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const pointsLeader = landing?.matchup?.skaterComparison?.leaders?.find((leader) => leader.category === 'points');
  // "J. Eichel" -> "Eichel"; the feed's lastName when it has one.
  const lastName = (person: { lastName?: { default?: string }; name?: { default?: string } } | undefined) =>
    person?.lastName?.default ?? person?.name?.default?.replace(/^[A-Z]\.\s*/, '') ?? null;
  const safeHeadshot = (url: unknown) =>
    typeof url === 'string' && url.startsWith('https://assets.nhle.com/') ? url : null;
  const leader = (person: LandingLeader | undefined) => {
    const name = lastName(person);
    return name && num(person?.value) !== null
      ? {
          name,
          points: person!.value!,
          number: num(person?.sweaterNumber),
          headshot: safeHeadshot(person?.headshot),
        }
      : null;
  };
  // Most games played: the regular starter (the feed doesn't name tonight's).
  const goalie = (side: 'awayTeam' | 'homeTeam') => {
    const leaders = landing?.matchup?.goalieComparison?.[side]?.leaders ?? [];
    const top = [...leaders].sort((a, b) => (num(b.gamesPlayed) ?? 0) - (num(a.gamesPlayed) ?? 0))[0];
    const name = lastName(top);
    return top && name
      ? {
          name,
          number: num(top.sweaterNumber),
          headshot: safeHeadshot(top.headshot),
          record: typeof top.record === 'string' ? top.record : null,
          gaa: num(top.gaa),
          savePct: num(top.savePctg),
        }
      : null;
  };
  const topScorer = (side: 'awayTeam' | 'homeTeam') => {
    const teamInfo = landing?.[side];
    const skaters = (landing?.matchup?.skaterSeasonStats?.skaters ?? []).filter(
      (skater) => skater.teamId === teamInfo?.id && num(skater.points) !== null,
    );
    const top = skaters.sort(
      (a, b) => (num(b.points) ?? 0) - (num(a.points) ?? 0) || (num(b.goals) ?? 0) - (num(a.goals) ?? 0),
    )[0];
    const name = lastName(top);
    const season = num(landing?.season);
    return top && name
      ? {
          name,
          number: num(top.sweaterNumber),
          headshot:
            season && teamInfo?.abbrev && /^[A-Z]{2,3}$/.test(teamInfo.abbrev) && num(top.playerId)
              ? `https://assets.nhle.com/mugs/nhl/${season}/${teamInfo.abbrev}/${top.playerId}.png`
              : null,
          goals: num(top.goals) ?? 0,
          assists: num(top.assists) ?? 0,
          points: num(top.points) ?? 0,
        }
      : null;
  };
  const team = (side: 'awayTeam' | 'homeTeam', person: LandingLeader | undefined) => {
    const stats = rail.teamSeasonStats?.[side];
    const last10 = rail.last10Record?.[side];
    return {
      goalie: goalie(side),
      topScorer: topScorer(side),
      last10: last10?.record ?? null,
      streak: last10?.streakType && num(last10.streak) ? `${last10.streakType}${last10.streak}` : null,
      ppPct: num(stats?.ppPctg),
      ppRank: num(stats?.ppPctgRank),
      pkPct: num(stats?.pkPctg),
      pkRank: num(stats?.pkPctgRank),
      goalsFor: num(stats?.goalsForPerGamePlayed),
      goalsForRank: num(stats?.goalsForPerGamePlayedRank),
      goalsAgainst: num(stats?.goalsAgainstPerGamePlayed),
      goalsAgainstRank: num(stats?.goalsAgainstPerGamePlayedRank),
      hot: leader(person),
    };
  };
  const body = JSON.stringify({
    gameId: Number(gameId),
    series: {
      awayWins: num(rail.seasonSeriesWins?.awayTeamWins) ?? 0,
      homeWins: num(rail.seasonSeriesWins?.homeTeamWins) ?? 0,
    },
    away: team('awayTeam', pointsLeader?.awayLeader),
    home: team('homeTeam', pointsLeader?.homeLeader),
  });
  const staleHeaders = new Headers(headers);
  staleHeaders.set('Cache-Control', `public, max-age=${PREGAME_STALE_SECONDS}`);
  ctx.waitUntil(
    Promise.all([
      cache.put(cacheKey, new Response(body, { headers })),
      cache.put(staleKey, new Response(body, { headers: staleHeaders })),
      writeSharedPregame(db, Number(gameId), body, Date.now()),
    ]),
  );
  headers.set('X-Proxy-Cache', 'MISS');
  return new Response(body, { status: 200, headers });
}

function upstreamUnavailable(pathname: string): Response {
  const headers = mergeProxyHeaders(new Response(), pathname);
  headers.set('Retry-After', String(UPSTREAM_COOLDOWN_SECONDS));
  return new Response(JSON.stringify({ error: 'NHL data temporarily unavailable' }), {
    status: 503,
    headers,
  });
}

function parseGameScoreProfileConfig(value: unknown): GameScoreProfileConfig | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const config = value as Record<string, unknown>;
  const sport = config.sport;
  const style = config.style;
  const layout = config.layout;
  const goalAnimation = config.goalAnimation;
  const rawTeams = config.teams;
  const rawGameId = config.gameId;
  const gameId = rawGameId === undefined || rawGameId === null ? undefined : Number(rawGameId);
  const refreshSeconds = Number(config.refreshSeconds);

  if (
    (sport !== 'nhl' && sport !== 'soccer' && !isFootballSport(sport)) ||
    (style !== 'broadcast' && style !== 'classic' && style !== 'minimal' && style !== 'arena') ||
    (layout !== 'compact' && layout !== 'stacked') ||
    (goalAnimation !== 'logo-storm' && goalAnimation !== 'jumbotron' && goalAnimation !== 'logo-rain') ||
    !Array.isArray(rawTeams) ||
    rawTeams.length > 32 ||
    !Number.isFinite(refreshSeconds) ||
    refreshSeconds < 10 ||
    refreshSeconds > 60 ||
    typeof config.playoffsOnly !== 'boolean' ||
    typeof config.showClock !== 'boolean' ||
    typeof config.muted !== 'boolean' ||
    (gameId !== undefined && (!Number.isInteger(gameId) || gameId <= 0))
  ) {
    return null;
  }

  const teams = Array.from(
    new Set(
      rawTeams.map((team) => (typeof team === 'string' ? team.trim().toUpperCase() : '')),
    ),
  );

  if (teams.some((team) => !team || team.length > 64)) {
    return null;
  }

  return {
    sport,
    mode: gameId === undefined ? 'auto' : 'manual',
    style,
    layout,
    goalAnimation,
    teams,
    ...(gameId === undefined ? {} : { gameId }),
    refreshSeconds: Math.round(refreshSeconds),
    playoffsOnly: config.playoffsOnly === true,
    showClock: config.showClock !== false,
    muted: config.muted === true,
    showCredit: true,
  };
}

function parseStoredGameScoreProfile(row: GameScoreProfileRow): {
  profileId: string;
  config: GameScoreProfileConfig;
  updatedAt: number;
} | null {
  try {
    const config = parseGameScoreProfileConfig(JSON.parse(row.config_json));
    return config
      ? { profileId: row.public_profile_id, config, updatedAt: row.updated_at }
      : null;
  } catch {
    return null;
  }
}

function profileNotConfiguredResponse(headers: Headers): Response {
  return jsonResponse({ error: 'Profile storage is not configured.' }, headers, 503);
}

async function handleMyGameScoreProfile(request: Request, env: Env): Promise<Response> {
  const headers = buildAuthCorsHeaders(request, env);
  const database = getProfileDb(env);

  if (!database) {
    return profileNotConfiguredResponse(headers);
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return jsonResponse({ error: 'Twitch sign-in is required.' }, headers, 401);
  }

  if (request.method === 'GET') {
    const row = await database
      .prepare(
        'SELECT public_profile_id, config_json, updated_at FROM game_score_profiles WHERE twitch_user_id = ?',
      )
      .bind(session.sub)
      .first<GameScoreProfileRow>();

    if (!row) {
      return jsonResponse({ error: 'Profile not found.' }, headers, 404);
    }

    const profile = parseStoredGameScoreProfile(row);
    return profile
      ? jsonResponse(profile, headers)
      : jsonResponse({ error: 'Saved profile is invalid.' }, headers, 500);
  }

  if (request.method !== 'PUT') {
    return new Response('Method not allowed', { status: 405, headers });
  }

  let payload: { config?: unknown };
  try {
    payload = (await request.json()) as { config?: unknown };
  } catch {
    return jsonResponse({ error: 'Configuration must be valid JSON.' }, headers, 400);
  }

  const config = parseGameScoreProfileConfig(payload.config);
  if (!config) {
    return jsonResponse({ error: 'Configuration contains invalid settings.' }, headers, 400);
  }

  const existing = await database
    .prepare('SELECT public_profile_id FROM game_score_profiles WHERE twitch_user_id = ?')
    .bind(session.sub)
    .first<{ public_profile_id: string }>();
  const profileId = existing?.public_profile_id ?? crypto.randomUUID().replace(/-/g, '');
  const updatedAt = Date.now();

  await database
    .prepare(
      `INSERT INTO game_score_profiles
        (twitch_user_id, public_profile_id, config_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(twitch_user_id) DO UPDATE SET
         config_json = excluded.config_json,
         updated_at = excluded.updated_at`,
    )
    .bind(session.sub, profileId, JSON.stringify(config), updatedAt, updatedAt)
    .run();

  return jsonResponse({ profileId, config, updatedAt }, headers);
}

async function handlePublicGameScoreProfile(request: Request, env: Env): Promise<Response> {
  const headers = buildPublicCorsHeaders();
  headers.set('Cache-Control', 'no-store');

  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers });
  }

  const database = getProfileDb(env);

  if (!database) {
    return profileNotConfiguredResponse(headers);
  }

  const profileId = decodeURIComponent(new URL(request.url).pathname.split('/').at(-1) ?? '');
  if (!/^[a-f0-9]{32}$/i.test(profileId)) {
    return jsonResponse({ error: 'Profile not found.' }, headers, 404);
  }

  const row = await database
    .prepare(
      'SELECT public_profile_id, config_json, updated_at FROM game_score_profiles WHERE public_profile_id = ?',
    )
    .bind(profileId)
    .first<GameScoreProfileRow>();

  if (!row) {
    return jsonResponse({ error: 'Profile not found.' }, headers, 404);
  }

  const profile = parseStoredGameScoreProfile(row);
  return profile
    ? jsonResponse(profile, headers)
    : jsonResponse({ error: 'Saved profile is invalid.' }, headers, 500);
}

async function handleTwitchStatus(request: Request, env: Env): Promise<Response> {
  const headers = buildAuthCorsHeaders(request, env);

  if (!isTwitchGateEnabled(env)) {
    return jsonResponse(
      {
        enabled: false,
        authenticated: false,
        entitled: false,
        login: null,
        userId: null,
        overlayToken: null,
      },
      headers,
    );
  }

  const session = await getSessionFromRequest(request, env);

  if (!session) {
    headers.append('Set-Cookie', clearCookie(SESSION_COOKIE_NAME));
  }

  return jsonResponse(
    {
      enabled: true,
      authenticated: !!session,
      entitled: !!session?.entitled,
      login: session?.login ?? null,
      userId: session?.sub ?? null,
      overlayToken:
        session?.entitled && env.TWITCH_SESSION_SECRET
          ? await createOverlayGrant(session, env.TWITCH_SESSION_SECRET)
          : null,
    },
    headers,
  );
}

async function handleTwitchVerify(request: Request, env: Env): Promise<Response> {
  const headers = buildAuthCorsHeaders(request, env);

  if (!isTwitchGateEnabled(env)) {
    return jsonResponse(
      {
        enabled: false,
        entitled: false,
        valid: false,
        userId: null,
      },
      headers,
    );
  }

  const token = new URL(request.url).searchParams.get('token');

  if (!token || !env.TWITCH_SESSION_SECRET) {
    return jsonResponse(
      {
        enabled: true,
        entitled: false,
        valid: false,
        userId: null,
      },
      headers,
    );
  }

  const grant = await verifySignedToken<TwitchGateGrant>(
    token,
    env.TWITCH_SESSION_SECRET,
  );

  if (!grant || grant.exp <= Date.now() || !grant.entitled) {
    return jsonResponse(
      {
        enabled: true,
        entitled: false,
        valid: false,
        userId: grant?.sub ?? null,
      },
      headers,
    );
  }

  return jsonResponse(
    {
      enabled: true,
      entitled: true,
      valid: true,
      userId: grant.sub,
    },
    headers,
  );
}

async function handleTwitchLogin(request: Request, env: Env): Promise<Response> {
  if (!isTwitchGateEnabled(env)) {
    return new Response('Twitch gate disabled', { status: 404 });
  }

  const missing = getMissingTwitchConfig(env);

  if (missing.length) {
    return new Response(
      `Missing Twitch gate config: ${missing.join(', ')}`,
      { status: 500 },
    );
  }

  const url = new URL(request.url);
  const statePayload = await createOAuthStatePayload(
    request,
    env,
    url.searchParams.get('return_to'),
  );

  const authorizeUrl = new URL(TWITCH_AUTHORIZE_URL);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('client_id', env.TWITCH_CLIENT_ID!);
  authorizeUrl.searchParams.set('redirect_uri', env.TWITCH_REDIRECT_URI!);
  authorizeUrl.searchParams.set('scope', 'user:read:follows');
  authorizeUrl.searchParams.set('force_verify', 'true');
  authorizeUrl.searchParams.set('state', statePayload.nonce);

  const response = new Response(null, {
    status: 302,
    headers: {
      Location: authorizeUrl.toString(),
    },
  });

  response.headers.append(
    'Set-Cookie',
    buildCookie(
      OAUTH_STATE_COOKIE_NAME,
      encodeBase64Url(JSON.stringify(statePayload)),
      600,
    ),
  );

  return response;
}

function appendAuthResult(target: string, result: string): string {
  const url = new URL(target);
  url.searchParams.set('twitch', result);
  return url.toString();
}

async function handleTwitchCallback(
  request: Request,
  env: Env,
): Promise<Response> {
  const cookies = parseCookies(request);
  const encodedStateCookie = cookies[OAUTH_STATE_COOKIE_NAME];
  const requestUrl = new URL(request.url);

  let statePayload: OAuthStatePayload | null = null;

  if (encodedStateCookie) {
    try {
      statePayload = JSON.parse(
        decodeBase64Url(encodedStateCookie),
      ) as OAuthStatePayload;
    } catch {
      statePayload = null;
    }
  }

  const returnTo = sanitizeReturnTo(
    request,
    env,
    statePayload?.returnTo ?? requestUrl.searchParams.get('return_to'),
  );

  const responseHeaders = new Headers({
    Location: appendAuthResult(returnTo, 'error'),
  });
  responseHeaders.append('Set-Cookie', clearCookie(OAUTH_STATE_COOKIE_NAME));

  if (!isTwitchGateEnabled(env)) {
    return new Response(null, {
      status: 302,
      headers: responseHeaders,
    });
  }

  const missing = getMissingTwitchConfig(env);

  if (missing.length) {
    return new Response(
      `Missing Twitch gate config: ${missing.join(', ')}`,
      { status: 500 },
    );
  }

  const state = requestUrl.searchParams.get('state');
  const code = requestUrl.searchParams.get('code');
  const authorizationError = requestUrl.searchParams.get('error');

  if (
    authorizationError ||
    !code ||
    !statePayload ||
    !state ||
    statePayload.nonce !== state
  ) {
    responseHeaders.set(
      'Location',
      appendAuthResult(returnTo, authorizationError ? 'denied' : 'invalid'),
    );

    return new Response(null, {
      status: 302,
      headers: responseHeaders,
    });
  }

  try {
    const tokenPayload = await exchangeCodeForToken(code, env);
    const validation = await validateTwitchToken(tokenPayload.access_token);
    const entitled = await checkTwitchFollow(
      tokenPayload.access_token,
      env.TWITCH_CLIENT_ID!,
      validation.user_id,
      env.TWITCH_BROADCASTER_ID!,
    );

    const session = {
      entitled,
      exp: Date.now() + getSessionTtlSeconds(env) * 1000,
      login: validation.login,
      sub: validation.user_id,
    } satisfies TwitchGateSession;

    const sessionToken = await createSignedToken(
      session,
      env.TWITCH_SESSION_SECRET!,
    );

    responseHeaders.append(
      'Set-Cookie',
      buildCookie(
        SESSION_COOKIE_NAME,
        sessionToken,
        getSessionTtlSeconds(env),
      ),
    );
    responseHeaders.set(
      'Location',
      appendAuthResult(returnTo, entitled ? 'connected' : 'not_following'),
    );

    return new Response(null, {
      status: 302,
      headers: responseHeaders,
    });
  } catch {
    return new Response(null, {
      status: 302,
      headers: responseHeaders,
    });
  }
}

function handleTwitchLogout(request: Request, env: Env): Response {
  const requestUrl = new URL(request.url);
  const returnTo = sanitizeReturnTo(
    request,
    env,
    requestUrl.searchParams.get('return_to'),
  );

  const headers = new Headers({
    Location: appendAuthResult(returnTo, 'signed_out'),
  });
  headers.append('Set-Cookie', clearCookie(SESSION_COOKIE_NAME));
  headers.append('Set-Cookie', clearCookie(OAUTH_STATE_COOKIE_NAME));

  return new Response(null, {
    status: 302,
    headers,
  });
}

async function routeRequest(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/twitch/')) return handleSharedTwitch(request, env);
    if (url.pathname.startsWith('/api/dancefloor/')) return handleDancefloor(request, env);

    if (request.method === 'OPTIONS') {
      if (
        url.pathname.startsWith('/auth/twitch/') ||
        url.pathname === '/api/me/game-score-profile'
      ) {
        return new Response(null, {
          status: 204,
          headers: buildAuthCorsHeaders(request, env),
        });
      }

      if (url.pathname.startsWith('/api/analytics/')) {
        return new Response(null, {
          status: 204,
          headers: buildAnalyticsCorsHeaders(),
        });
      }

      if (url.pathname.startsWith('/api/globe/')) {
        return new Response(null, {
          status: 204,
          headers: url.pathname.startsWith('/api/globe/profiles/') ? sharedTwitchCors(request, env, buildGlobeCorsHeaders()) : buildGlobeCorsHeaders(),
        });
      }

      return new Response(null, {
        status: 204,
        headers: buildPublicCorsHeaders(),
      });
    }

    if (url.pathname === '/auth/twitch/status') {
      return handleTwitchStatus(request, env);
    }

    if (url.pathname === '/auth/twitch/login') {
      return handleTwitchLogin(request, env);
    }

    if (url.pathname === '/auth/twitch/callback') {
      return handleTwitchCallback(request, env);
    }

    if (url.pathname === '/auth/twitch/logout') {
      return handleTwitchLogout(request, env);
    }

    if (url.pathname === '/auth/twitch/verify') {
      return handleTwitchVerify(request, env);
    }

    if (url.pathname === '/api/analytics/events') {
      return handleAnalyticsEvent(request, env);
    }

    if (url.pathname === '/api/analytics/dashboard') {
      return handleAnalyticsDashboard(request, env);
    }

    if (url.pathname === '/api/analytics/alerts/test') {
      return handleAlertTest(request, env);
    }

    if (url.pathname === '/api/analytics/access') {
      return handleAnalyticsAccess(request, env);
    }

    if (url.pathname === '/api/analytics/heartbeat') {
      return handleOverlayHeartbeat(request, env);
    }

    if (url.pathname === '/api/me/game-score-profile') {
      return handleMyGameScoreProfile(request, env);
    }

    if (url.pathname.startsWith('/api/game-score-profiles/')) {
      return handlePublicGameScoreProfile(request, env);
    }

    if (url.pathname === '/api/analytics/trend') {
      return handleAnalyticsTrend(request, env);
    }

    if (url.pathname === '/api/analytics/users') {
      return handleAnalyticsUsers(request, env);
    }

    if (url.pathname === '/api/analytics/users/requests') {
      return handleAnalyticsUserRequests(request, env);
    }

    if (url.pathname === '/api/analytics/summary') {
      return handleAnalyticsSummary(request, env);
    }

    if (url.pathname.startsWith('/api/globe/profiles/')) {
      return handleGlobeProfile(request, env);
    }

    if (url.pathname === '/api/globe/checkins') {
      return handleGlobeCheckIns(request, env);
    }

    if (
      url.pathname.startsWith('/api/globe/sessions/') &&
      url.pathname.endsWith('/clear')
    ) {
      return handleClearGlobeSession(request, env);
    }

    return proxyRequest(request, env, ctx);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    let response: Response;

    try {
      response = await routeRequest(request, env, ctx);
    } catch {
      // Uncaught errors would otherwise surface as Cloudflare error 1101 with
      // no CORS headers, which the overlay can't even read.
      response = new Response(JSON.stringify({ error: 'Internal error' }), {
        status: 500,
        headers: buildPublicCorsHeaders(),
      });
    }

    if (request.method !== 'OPTIONS') {
      countRequest(getRouteGroup(new URL(request.url).pathname), getResponseOutcome(response));
      maybeFlushRequestCounters(env, ctx);
    }

    return response;
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runOpsCron(env, controller.scheduledTime));
  },
};
