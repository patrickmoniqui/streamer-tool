import { useCallback, useMemo, useState } from 'react';
import { fetchAdminUsers, type AdminUser, type AdminUsers, type UserPlace } from '../../lib/adminAnalytics';

const OVERLAY_LABELS: Record<string, string> = {
  'game-score': 'Game score',
  globe: 'Globe',
  scoreboard: 'Scoreboard',
};

function isKnown(value: string | null): value is string {
  return Boolean(value) && !/^Unknown/.test(value!);
}

function describePlace(place: UserPlace | null): { where: string; device: string } | null {
  if (!place) return null;
  const where = [place.city, place.region, place.country].filter(isKnown).join(', ') || 'Unknown location';
  const device = [place.platform, place.browser, place.network].filter(isKnown).join(' · ');
  return { where, device };
}

function matches(user: AdminUser, query: string): boolean {
  const haystack = [
    user.channel,
    user.installId,
    user.id,
    user.overlay?.city,
    user.overlay?.region,
    user.overlay?.country,
    user.overlay?.browser,
    user.overlay?.platform,
    user.overlay?.network,
    user.setup?.city,
    user.setup?.region,
    user.setup?.country,
    user.setup?.browser,
    user.setup?.platform,
    user.setup?.network,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(query);
}

function PlaceCell({ place, formatAge, now }: { place: UserPlace | null; formatAge: (t: number, now: number) => string; now: number }) {
  const described = describePlace(place);
  if (!described || !place) return <td className="ops-muted">—</td>;
  return (
    <td>
      <span>{described.where}</span>
      {described.device ? <span className="ops-user-sub">{described.device}</span> : null}
      <span className="ops-user-sub">{formatAge(place.at, now)}</span>
    </td>
  );
}

/** Per-install table for debugging one streamer's setup. Loads only when opened. */
export function UsersSection({
  credential,
  days,
  now,
  formatAge,
}: {
  credential: string;
  days: number;
  now: number;
  formatAge: (timestamp: number | null, now: number) => string;
}) {
  const [data, setData] = useState<AdminUsers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [liveOnly, setLiveOnly] = useState(false);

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

  const rows = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return (data?.users ?? []).filter(
      (user) => (!liveOnly || user.live.length > 0) && (!normalized || matches(user, normalized)),
    );
  }, [data, query, liveOnly]);

  const liveCount = data?.users.filter((user) => user.live.length > 0).length ?? 0;
  const loadedFor = data && data.days !== days ? ` (loaded for ${data.days} days; reload for the new range)` : '';

  return (
    <details
      className="ops-card ops-details ops-users-section"
      onToggle={(event) => {
        if ((event.currentTarget as HTMLDetailsElement).open && !data && !loading) void load();
      }}
    >
      <summary>Users (debugging)</summary>
      <p className="ops-muted">
        One row per install seen in the last {days} {days === 1 ? 'day' : 'days'}, plus every overlay open right now.
        &ldquo;Overlay&rdquo; is where the overlay itself runs (usually OBS); &ldquo;Settings&rdquo; is the browser the
        streamer set it up in. Locations are Cloudflare&apos;s guess from the IP: country is reliable, city often isn&apos;t.
        {loadedFor}
      </p>

      <div className="ops-users-toolbar">
        <input
          type="search"
          className="admin-input"
          placeholder="Filter by channel, city, country, browser or install ID"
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

      {data ? (
        rows.length ? (
          <div className="admin-table-wrap ops-table-scroll">
            <table className="admin-table ops-users-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Status</th>
                  <th>Overlay seen from</th>
                  <th>Settings seen from</th>
                  <th className="ops-num">Loads</th>
                  <th className="ops-num">Settings</th>
                  <th className="ops-num">Copies</th>
                  <th>First seen</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((user) => {
                  const issues = user.live.reduce((sum, entry) => sum + entry.issues, 0);
                  const lastIssue = user.live.find((entry) => entry.lastIssue)?.lastIssue;
                  return (
                    <tr key={user.id}>
                      <td>
                        {user.channel ? (
                          <a href={`https://www.twitch.tv/${user.channel}`} target="_blank" rel="noreferrer">
                            {user.channel}
                          </a>
                        ) : (
                          <span>No channel</span>
                        )}
                        {user.installId || !user.channel ? (
                          <code className="ops-user-sub" title={user.installId ?? user.id}>
                            {(user.installId ?? user.id).slice(0, 12)}
                          </code>
                        ) : null}
                      </td>
                      <td>
                        {user.live.length ? (
                          <>
                            <span className="ops-user-live">
                              Live: {user.live.map((entry) => OVERLAY_LABELS[entry.overlay] ?? entry.overlay).join(', ')}
                            </span>
                            {issues ? (
                              <span className="ops-user-sub">
                                {issues} {issues === 1 ? 'issue' : 'issues'}
                                {lastIssue ? `, last: ${lastIssue}` : ''}
                              </span>
                            ) : null}
                          </>
                        ) : (
                          <span>Last seen {formatAge(user.lastSeen, now)}</span>
                        )}
                      </td>
                      <PlaceCell place={user.overlay} formatAge={formatAge} now={now} />
                      <PlaceCell place={user.setup} formatAge={formatAge} now={now} />
                      <td className="ops-num">{user.overlayLoads.toLocaleString()}</td>
                      <td className="ops-num">{user.settingsViews.toLocaleString()}</td>
                      <td className="ops-num">{user.linkCopies.toLocaleString()}</td>
                      <td>{user.firstSeen ? formatAge(user.firstSeen, now) : '—'}</td>
                    </tr>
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
    </details>
  );
}
