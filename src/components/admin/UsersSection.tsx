import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchAdminUsers,
  fetchLoggedRequests,
  type AdminUser,
  type AdminUsers,
  type LoggedRequests,
  type UserPlace,
  type UserSettings,
} from '../../lib/adminAnalytics';
import { ADMIN_PREVIEW_PARAM } from '../../lib/analytics';

const LIVE_OVERLAY_LABELS: Record<string, string> = {
  'game-score': 'Game score',
  globe: 'Globe',
  scoreboard: 'Scoreboard',
};
const STYLE_LABELS: Record<string, string> = {
  broadcast: 'Broadcast',
  classic: 'Classic',
  minimal: 'Minimal',
  arena: 'Arena',
};
const ANIMATION_LABELS: Record<string, string> = {
  'logo-storm': 'Logo storm',
  jumbotron: 'Jumbotron',
  'logo-rain': 'Logo rain',
};

type FormatAge = (timestamp: number | null, now: number) => string;

const regionNames = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;

/** Cloudflare stores ISO codes ("CA"); show "Canada". */
function countryName(code: string): string {
  if (!/^[A-Z]{2}$/i.test(code)) return code;
  try {
    return regionNames?.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** Flag image plus country name. Images, because Windows has no flag emoji. */
function Country({ code }: { code: string | null | undefined }) {
  if (!isKnown(code)) return <>—</>;
  const iso = /^[A-Z]{2}$/i.test(code) && !/^(XX|T1)$/i.test(code) ? code.toLowerCase() : null;
  return (
    <span className="ops-country">
      {iso ? (
        <img
          className="ops-flag"
          src={`https://flagcdn.com/w40/${iso}.png`}
          alt=""
          width={20}
          height={15}
          loading="lazy"
          onError={(event) => {
            event.currentTarget.style.display = 'none';
          }}
        />
      ) : null}
      {countryName(code)}
    </span>
  );
}

function isKnown(value: string | null | undefined): value is string {
  return Boolean(value) && !/^Unknown/i.test(value!);
}

/** Which overlay a recorded page path belongs to. */
function getOverlayKind(path: string | null | undefined): string | null {
  if (!path) return null;
  if (path.includes('live-goal')) return 'Live goal';
  if (path.includes('globe')) return 'Globe';
  if (path.includes('game-score')) return 'Game score';
  if (path.includes('overlay')) return 'Scoreboard';
  return path;
}

function describeWhere(place: UserPlace | null): string | null {
  if (!place) return null;
  return [place.city, place.region].filter(isKnown).join(', ') || null;
}

function describeDevice(place: UserPlace | null): string | null {
  if (!place) return null;
  return [place.browser, place.platform].filter(isKnown).join(' · ') || null;
}

function describeTeams(settings: UserSettings): string {
  if (!settings.teams || settings.teams === 'AUTO') return 'Auto';
  return settings.teams.split(',').join(', ');
}

function onOff(value: boolean | null | undefined): string | null {
  return value === null || value === undefined ? null : value ? 'On' : 'Off';
}

function label(map: Record<string, string>, value: string | null | undefined): string | null {
  return value ? map[value] ?? value : null;
}

/** The place to show first: where the overlay runs, else where it was set up. */
function primaryPlace(user: AdminUser): UserPlace | null {
  return user.overlay ?? user.setup;
}

/** This admin page's own build: the latest deploy. */
const LATEST_BUILD = Number(__APP_BUILD_NUMBER__) || null;

/** The build the user's overlay runs: a live heartbeat first, else the last overlay load. */
function userBuild(user: AdminUser): { version: string | null; build: string | null } | null {
  const live = user.live
    .filter((entry) => entry.build || entry.version)
    .sort((a, b) => Number(b.build ?? 0) - Number(a.build ?? 0))[0];
  const source = live ?? user.overlay ?? user.setup;
  return source?.build || source?.version ? { version: source.version ?? null, build: source.build ?? null } : null;
}

function formatBuild(info: { version: string | null; build: string | null } | null): string | null {
  if (!info) return null;
  return [info.version ? `v${info.version}` : null, info.build ? `#${info.build}` : null].filter(Boolean).join(' ');
}

/** How many deploys behind the latest; null when unknown (local builds, old records). */
function buildsBehind(info: { build: string | null } | null): number | null {
  const build = Number(info?.build);
  return LATEST_BUILD && Number.isFinite(build) && build > 0 ? Math.max(0, LATEST_BUILD - build) : null;
}

function VersionCell({ user }: { user: AdminUser }) {
  const info = userBuild(user);
  const behind = buildsBehind(info);
  if (!info) return <>—</>;
  return (
    <>
      {formatBuild(info)}
      {behind === null ? null : behind === 0 ? (
        <span className="ops-user-sub">Latest</span>
      ) : (
        <span className="ops-user-sub is-issue">
          {behind} {behind === 1 ? 'build' : 'builds'} behind
        </span>
      )}
    </>
  );
}

/** The hashed network blocks an install was seen on: where the overlay runs, then where it was set up. */
function networkKeys(user: AdminUser): string[] {
  return [...new Set([user.overlay?.networkKey, user.setup?.networkKey].filter((key): key is string => Boolean(key)))];
}

function searchText(user: AdminUser): string {
  const settings = user.settings;
  return [
    user.channel,
    user.installId,
    user.id,
    ...networkKeys(user),
    ...[user.overlay, user.setup].flatMap((place) =>
      place ? [place.city, place.region, place.country, place.country ? countryName(place.country) : null, place.browser, place.platform, place.network] : [],
    ),
    getOverlayKind(settings?.path),
    settings?.sport,
    settings?.teams,
    settings?.style,
    settings?.layout,
    settings?.goalAnimation,
    ...user.live.map((entry) => entry.lastIssue),
    ...getUserUrls(user).map((entry) => entry.url),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function tally(users: AdminUser[], pick: (user: AdminUser) => string | null): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const user of users) {
    const value = pick(user);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function Breakdown({ title, entries }: { title: string; entries: Array<[string, number]> }) {
  if (!entries.length) return null;
  const shown = entries.slice(0, 6);
  const rest = entries.slice(6).reduce((sum, [, count]) => sum + count, 0);
  return (
    <p className="ops-setups-breakdown">
      <span className="ops-setups-breakdown-label">{title}</span>
      {[...shown.map(([value, count]) => `${value} ${count}`), ...(rest ? [`Other ${rest}`] : [])].join(' · ')}
    </p>
  );
}

function Detail({ label: title, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{title}</dt>
      <dd>{children ?? '—'}</dd>
    </div>
  );
}

function PlaceDetail({ title, place, formatAge, now }: { title: string; place: UserPlace | null; formatAge: FormatAge; now: number }) {
  return (
    <Detail label={title}>
      {place ? (
        <>
          <Country code={place.country} />
          {describeWhere(place) ? <span className="ops-user-sub">{describeWhere(place)}</span> : null}
          <span className="ops-user-sub">
            {[describeDevice(place), isKnown(place.network) ? place.network : null].filter(Boolean).join(' · ') ||
              'Unknown browser'}
          </span>
          <span className="ops-user-sub">
            {formatAge(place.at, now)}
            {place.path ? ` · ${place.path}` : ''}
          </span>
          {place.build || place.version ? (
            <span className="ops-user-sub">
              {formatBuild({ version: place.version ?? null, build: place.build ?? null })}
            </span>
          ) : null}
        </>
      ) : null}
    </Detail>
  );
}

/**
 * The link the streamer actually pasted in OBS. Globe (and Dancefloor) links are
 * /globe/<channel>?…; the site's 404 page redirects them to /globe/overlay.html?…#channel=<channel>,
 * which is what the overlay sees and reports. Turn it back. Older overlays (before v0.2.9)
 * dropped the #channel part, so fall back to the channel the heartbeat reported.
 */
function toStreamerUrl(url: string, channel: string | null): string {
  try {
    const parsed = new URL(url);
    const kind = parsed.pathname.match(/^(.*\/(?:globe|dancefloor))\/overlay\.html$/)?.[1];
    const linkChannel = new URLSearchParams(parsed.hash.slice(1)).get('channel') || channel;
    if (!kind || !linkChannel || !/^[a-z0-9_]+$/i.test(linkChannel)) return url;
    parsed.pathname = `${kind}/${linkChannel.toLowerCase()}`;
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return url;
  }
}

/** The URLs an install was seen on: live overlays first, then its latest OBS load, then the settings page. */
function getUserUrls(user: AdminUser): Array<{ label: string; url: string }> {
  const found: Array<{ label: string; url: string }> = [];
  const add = (label: string, recorded: string | null | undefined) => {
    const url = recorded ? toStreamerUrl(recorded, user.channel) : null;
    if (url && !found.some((entry) => entry.url === url)) found.push({ label, url });
  };
  for (const entry of user.live) add(`Live ${LIVE_OVERLAY_LABELS[entry.overlay] ?? entry.overlay}`, entry.url);
  add('Overlay in OBS', user.overlay?.url);
  add('Settings page', user.setup?.url);
  return found;
}

/** Same page, marked so opening it doesn't count as that streamer's load or heartbeat. */
function toPreviewUrl(url: string): string {
  try {
    const preview = new URL(url);
    preview.searchParams.set(ADMIN_PREVIEW_PARAM, '1');
    return preview.toString();
  } catch {
    return url;
  }
}

function UrlRow({ label: title, url }: { label: string; url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <li className="ops-user-url">
      <span className="ops-user-url-label">{title}</span>
      <code className="ops-user-url-text">{url}</code>
      <span className="ops-user-url-actions">
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            void navigator.clipboard?.writeText(url).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        <a
          className="secondary-button"
          href={toPreviewUrl(url)}
          target="_blank"
          rel="noreferrer noopener"
          title="Opens without counting as this streamer's load"
        >
          Open
        </a>
      </span>
    </li>
  );
}

const LOGGED_REQUEST_HOURS = [
  [24, '24 h'],
  [72, '3 days'],
  [168, '7 days'],
] as const;

/**
 * This install's requests in Cloudflare's request logs, read when asked (never stored):
 * heartbeats carrying its install ID, plus requests from its hashed IP block.
 */
function LoggedRequestsDetail({
  credential,
  target,
  formatAge,
  now,
}: {
  credential: string;
  target: { installId: string } | { channel: string };
  formatAge: FormatAge;
  now: number;
}) {
  const [hours, setHours] = useState<number>(24);
  const [data, setData] = useState<LoggedRequests | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      setData(await fetchLoggedRequests(credential, target, hours));
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to read Cloudflare logs.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ops-user-urls">
      <dt>Logged requests</dt>
      <dd>
        <div className="ops-users-toolbar" onClick={(event) => event.stopPropagation()}>
          <select
            className="admin-input"
            value={hours}
            onChange={(event) => setHours(Number(event.target.value))}
            aria-label="Logged requests window"
          >
            {LOGGED_REQUEST_HOURS.map(([value, text]) => (
              <option key={value} value={value}>
                Last {text}
              </option>
            ))}
          </select>
          <button type="button" className="secondary-button" onClick={() => void load()} disabled={loading}>
            {loading ? 'Loading…' : data ? 'Reload' : 'Load from Cloudflare'}
          </button>
        </div>
        {error ? <span className="ops-user-sub is-issue" role="alert">{error}</span> : null}
        {data ? (
          <>
            <span className="ops-user-sub">
              {data.requests.length} found · about 1% of requests are logged, kept 7 days
              {data.networkKeys ? ` · ${data.scanned.toLocaleString()} logged requests checked by IP` : ' · no hashed IP for this install yet'}
              {data.complete ? '' : ' (more exist: narrow the window)'}
            </span>
            {data.requests.length ? (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Request</th>
                      <th>Status</th>
                      <th>IP</th>
                      <th>Where</th>
                      <th>Browser</th>
                      <th>Match</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.requests.map((entry) => (
                      <tr key={entry.id ?? `${entry.at}-${entry.path}`}>
                        <td title={new Date(entry.at).toLocaleString()}>{formatAge(entry.at, now)}</td>
                        <td>
                          <code>{[entry.method, entry.path].filter(Boolean).join(' ')}</code>
                        </td>
                        <td>
                          {entry.status ?? '—'}
                          {entry.durationMs !== null ? <span className="ops-user-sub">{entry.durationMs} ms</span> : null}
                        </td>
                        <td>
                          <code>{entry.ip ?? '—'}</code>
                        </td>
                        <td>
                          {[entry.city, entry.country].filter(isKnown).join(', ') || '—'}
                          {isKnown(entry.network) ? <span className="ops-user-sub">{entry.network}</span> : null}
                        </td>
                        <td>
                          {entry.obsVersion ? `OBS ${entry.obsVersion}` : isKnown(entry.browser) ? entry.browser : '—'}
                          {isKnown(entry.platform) ? <span className="ops-user-sub">{entry.platform}</span> : null}
                        </td>
                        <td
                          title={
                            entry.matchedBy === 'install'
                              ? `Heartbeat with this ${'installId' in target ? 'install ID' : 'channel'}`
                              : 'Same hashed IP block'
                          }
                        >
                          {entry.matchedBy === 'install' ? ('installId' in target ? 'Install' : 'Channel') : 'IP block'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        ) : null}
      </dd>
    </div>
  );
}

/** Every install with where it runs, in what browser and with which setup: for debugging one streamer's case. */
export function UsersSection({
  credential,
  days,
  now,
  formatAge,
}: {
  credential: string;
  days: number;
  now: number;
  formatAge: FormatAge;
}) {
  const [data, setData] = useState<AdminUsers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [liveOnly, setLiveOnly] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fetchAdminUsers(credential, days));
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load users.');
    } finally {
      setLoading(false);
    }
  }, [credential, days]);

  // Follows the page's range filter.
  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return (data?.users ?? []).filter(
      (user) => (!liveOnly || user.live.length > 0) && (!normalized || searchText(user).includes(normalized)),
    );
  }, [data, query, liveOnly]);

  const liveCount = data?.users.filter((user) => user.live.length > 0).length ?? 0;

  return (
    <div className="ops-card ops-users-section">
      <h3 className="ops-card-title">
        Users <span className="ops-muted">· {data ? `${data.users.length} installs` : 'loading'}</span>
      </h3>
      <p className="ops-muted">
        One row per install seen in the last {days} {days === 1 ? 'day' : 'days'}, plus every overlay open now. Location
        and browser are where the overlay runs (usually OBS), else where it was set up. Click a row for both. Locations
        are Cloudflare&apos;s guess from the IP: country is reliable, city often isn&apos;t.
      </p>

      <div className="ops-users-toolbar">
        <input
          type="search"
          className="admin-input"
          placeholder="Filter by channel, country, city, browser, sport, team, style or error"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Filter users"
        />
        <label className="ops-users-toggle">
          <input type="checkbox" checked={liveOnly} onChange={(event) => setLiveOnly(event.target.checked)} />
          Live only ({liveCount})
        </label>
        <button type="button" className="secondary-button" onClick={() => void load()} disabled={loading}>
          {loading ? 'Loading…' : 'Reload'}
        </button>
      </div>

      {error ? <p className="ops-muted" role="alert">{error}</p> : null}

      {rows.length ? (
        <div className="ops-setups-summary">
          <Breakdown title="Country" entries={tally(rows, (user) => {
              const code = primaryPlace(user)?.country;
              return isKnown(code) ? countryName(code) : null;
            })} />
          <Breakdown title="Browser" entries={tally(rows, (user) => primaryPlace(user)?.browser ?? null)} />
          <Breakdown title="OS" entries={tally(rows, (user) => primaryPlace(user)?.platform ?? null)} />
          <Breakdown title="Overlay" entries={tally(rows, (user) => getOverlayKind(user.settings?.path))} />
          <Breakdown title="Style" entries={tally(rows, (user) => label(STYLE_LABELS, user.settings?.style))} />
          <Breakdown title="Sound" entries={tally(rows, (user) => onOff(user.settings?.sound))} />
          <Breakdown title="Version" entries={tally(rows, (user) => formatBuild(userBuild(user)))} />
        </div>
      ) : null}

      {data ? (
        rows.length ? (
          <div className="admin-table-wrap ops-table-scroll">
            <table className="admin-table ops-users-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th title="Shortened (/24 or /48) and hashed; changes monthly">IP (hashed)</th>
                  <th>Status</th>
                  <th>Location</th>
                  <th>Browser</th>
                  <th>Overlay</th>
                  <th>Look</th>
                  <th>Clock · Sound</th>
                  <th>Version</th>
                  <th className="ops-num">Loads</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((user) => {
                  const place = primaryPlace(user);
                  const settings = user.settings ?? null;
                  const issues = user.live.reduce((sum, entry) => sum + entry.issues, 0);
                  const lastIssue = user.live.find((entry) => entry.lastIssue)?.lastIssue;
                  const isOpen = expanded === user.id;
                  return (
                    <Fragment key={user.id}>
                      <tr
                        className={`ops-users-row${isOpen ? ' is-open' : ''}`}
                        onClick={() => setExpanded(isOpen ? null : user.id)}
                        aria-expanded={isOpen}
                      >
                        <td>
                          {user.channel ? (
                            <a
                              href={`https://www.twitch.tv/${user.channel}`}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(event) => event.stopPropagation()}
                            >
                              {user.channel}
                            </a>
                          ) : (
                            <span>No channel</span>
                          )}
                          <code className="ops-user-sub" title={user.installId ?? user.id}>
                            {(user.installId ?? user.id).slice(0, 12)}
                          </code>
                        </td>
                        <td>
                          {networkKeys(user).length
                            ? networkKeys(user).map((key) => (
                                <button
                                  key={key}
                                  type="button"
                                  className="ops-network-badge"
                                  title="Hashed IP (/24 or /48). Click to show every install with the same hash."
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setQuery(key);
                                  }}
                                >
                                  {key}
                                </button>
                              ))
                            : '—'}
                        </td>
                        <td>
                          {user.live.length ? (
                            <>
                              <span className="ops-user-live">
                                Live: {user.live.map((entry) => LIVE_OVERLAY_LABELS[entry.overlay] ?? entry.overlay).join(', ')}
                              </span>
                              {issues ? (
                                <span className="ops-user-sub is-issue">
                                  {issues} {issues === 1 ? 'issue' : 'issues'}
                                  {lastIssue ? `: ${lastIssue}` : ''}
                                </span>
                              ) : null}
                            </>
                          ) : (
                            <span>Seen {formatAge(user.lastSeen, now)}</span>
                          )}
                        </td>
                        <td>
                          <Country code={place?.country} />
                          {isKnown(place?.city) ? <span className="ops-user-sub">{place!.city}</span> : null}
                        </td>
                        <td>
                          {isKnown(place?.browser) ? place!.browser : '—'}
                          {isKnown(place?.platform) ? <span className="ops-user-sub">{place!.platform}</span> : null}
                        </td>
                        <td>
                          {getOverlayKind(settings?.path) ?? '—'}
                          {settings ? (
                            <span className="ops-user-sub">
                              {[settings.sport?.toUpperCase(), describeTeams(settings)].filter(Boolean).join(' · ')}
                            </span>
                          ) : null}
                        </td>
                        <td>
                          {label(STYLE_LABELS, settings?.style) ?? '—'}
                          {settings ? (
                            <span className="ops-user-sub">
                              {[settings.layout, label(ANIMATION_LABELS, settings.goalAnimation)].filter(Boolean).join(' · ')}
                            </span>
                          ) : null}
                        </td>
                        <td>
                          {settings ? `${onOff(settings.showClock) ?? '—'} · ${onOff(settings.sound) ?? '—'}` : '—'}
                        </td>
                        <td>
                          <VersionCell user={user} />
                        </td>
                        <td className="ops-num">{user.overlayLoads.toLocaleString()}</td>
                      </tr>
                      {isOpen ? (
                        <tr className="ops-users-detail">
                          <td colSpan={10}>
                            <dl>
                              <Detail label="Install ID">
                                <code>{user.installId ?? user.id}</code>
                              </Detail>
                              <PlaceDetail title="Overlay runs in" place={user.overlay} formatAge={formatAge} now={now} />
                              <PlaceDetail title="Set up in" place={user.setup} formatAge={formatAge} now={now} />
                              <Detail label="Setup">
                                {settings ? (
                                  <>
                                    {[getOverlayKind(settings.path), settings.sport?.toUpperCase(), settings.mode]
                                      .filter(Boolean)
                                      .join(' · ')}
                                    <span className="ops-user-sub">Teams: {describeTeams(settings)}</span>
                                    <span className="ops-user-sub">
                                      {[
                                        label(STYLE_LABELS, settings.style),
                                        settings.layout,
                                        label(ANIMATION_LABELS, settings.goalAnimation),
                                        `clock ${onOff(settings.showClock) ?? '?'}`,
                                        `sound ${onOff(settings.sound) ?? '?'}`,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </span>
                                    <span className="ops-user-sub">Recorded {formatAge(settings.at, now)}</span>
                                  </>
                                ) : null}
                              </Detail>
                              <Detail label="IP (shortened, hashed)">
                                {networkKeys(user).length ? (
                                  <>
                                    {networkKeys(user).map((key) => (
                                      <code key={key} className="ops-user-sub">{key}</code>
                                    ))}
                                  </>
                                ) : null}
                              </Detail>
                              <Detail label="Activity">
                                {`${user.overlayLoads} loads · ${user.settingsViews} settings views · ${user.linkCopies} link copies`}
                                <span className="ops-user-sub">
                                  First seen {user.firstSeen ? formatAge(user.firstSeen, now) : '—'} · last seen{' '}
                                  {formatAge(user.lastSeen, now)}
                                </span>
                              </Detail>
                              <div className="ops-user-urls">
                                <dt>URLs</dt>
                                <dd>
                                  {getUserUrls(user).length ? (
                                    <ul>
                                      {getUserUrls(user).map((entry) => (
                                        <UrlRow key={entry.url} label={entry.label} url={entry.url} />
                                      ))}
                                    </ul>
                                  ) : (
                                    <span className="ops-muted">
                                      Not recorded yet: URLs are sent from the next time this overlay loads.
                                    </span>
                                  )}
                                </dd>
                              </div>
                              {user.installId || user.channel ? (
                                <LoggedRequestsDetail
                                  key={user.installId ?? user.channel}
                                  credential={credential}
                                  target={user.installId ? { installId: user.installId } : { channel: user.channel! }}
                                  formatAge={formatAge}
                                  now={now}
                                />
                              ) : null}
                              {user.live.length ? (
                                <Detail label="Live overlays">
                                  {user.live.map((entry) => (
                                    <span key={entry.overlay} className="ops-user-sub">
                                      {LIVE_OVERLAY_LABELS[entry.overlay] ?? entry.overlay} · up{' '}
                                      {formatAge(entry.since, now).replace(' ago', '')}
                                      {entry.build || entry.version ? ` · ${formatBuild({ version: entry.version ?? null, build: entry.build ?? null })}` : ''}
                                      {' '}· {entry.issues} issues
                                      {entry.lastIssue ? ` · last: ${entry.lastIssue}` : ''}
                                    </span>
                                  ))}
                                </Detail>
                              ) : null}
                            </dl>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="ops-muted">No users match.</p>
        )
      ) : null}

      {data && data.users.length >= data.limit ? (
        <p className="ops-footnote">Showing the {data.limit} most recent installs.</p>
      ) : null}
    </div>
  );
}
