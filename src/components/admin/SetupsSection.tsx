import { useCallback, useMemo, useState } from 'react';
import { fetchAdminUsers, type AdminUser, type AdminUsers, type UserSettings } from '../../lib/adminAnalytics';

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

/** Which overlay a recorded page path belongs to. */
function getOverlayKind(path: string | null): string {
  if (!path) return '—';
  if (path.includes('live-goal')) return 'Live goal';
  if (path.includes('globe')) return 'Globe';
  if (path.includes('game-score')) return 'Game score';
  if (path.includes('overlay')) return 'Scoreboard';
  return path;
}

function describeTeams(settings: UserSettings): string {
  if (!settings.teams || settings.teams === 'AUTO') return 'Auto';
  return settings.teams.split(',').join(', ');
}

function yesNo(value: boolean | null): string {
  return value === null ? '—' : value ? 'On' : 'Off';
}

function Breakdown({ label, counts }: { label: string; counts: Map<string, number> }) {
  if (!counts.size) return null;
  return (
    <p className="ops-setups-breakdown">
      <span className="ops-setups-breakdown-label">{label}</span>
      {[...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([value, count]) => `${value} ${count}`)
        .join(' · ')}
    </p>
  );
}

function count(users: AdminUser[], pick: (settings: UserSettings) => string | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const user of users) {
    const value = user.settings ? pick(user.settings) : null;
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

/** One row per install with the setup its overlay runs: who uses what. Loads only when opened. */
export function SetupsSection({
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
      setError(loadError instanceof Error ? loadError.message : 'Unable to load setups.');
    } finally {
      setLoading(false);
    }
  }, [credential, days]);

  const withSettings = useMemo(() => (data?.users ?? []).filter((user) => user.settings), [data]);
  const rows = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return withSettings.filter((user) => {
      if (liveOnly && !user.live.length) return false;
      if (!normalized) return true;
      const settings = user.settings!;
      return [
        user.channel,
        user.installId,
        getOverlayKind(settings.path),
        settings.sport,
        settings.teams,
        settings.style,
        settings.layout,
        settings.goalAnimation,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(normalized);
    });
  }, [withSettings, query, liveOnly]);

  const loadedFor = data && data.days !== days ? ` (loaded for ${data.days} days; reload for the new range)` : '';

  return (
    <details
      className="ops-card ops-details ops-users-section"
      onToggle={(event) => {
        if ((event.currentTarget as HTMLDetailsElement).open && !data && !loading) void load();
      }}
    >
      <summary>Who uses what</summary>
      <p className="ops-muted">
        The setup each install&apos;s overlay runs, from its latest load in the last {days}{' '}
        {days === 1 ? 'day' : 'days'} (or the link it copied, if it never loaded). Sport, goal animation and sound
        are only known for loads after they started being recorded.
        {loadedFor}
      </p>

      <div className="ops-users-toolbar">
        <input
          type="search"
          className="admin-input"
          placeholder="Filter by channel, overlay, sport, team or style"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Filter setups"
        />
        <label className="ops-users-toggle">
          <input type="checkbox" checked={liveOnly} onChange={(event) => setLiveOnly(event.target.checked)} />
          Live only
        </label>
        <button type="button" className="secondary-button" onClick={() => void load()} disabled={loading}>
          {loading ? 'Loading…' : 'Reload'}
        </button>
      </div>

      {error ? <p className="ops-muted" role="alert">{error}</p> : null}

      {rows.length ? (
        <div className="ops-setups-summary">
          <Breakdown label="Overlay" counts={count(rows, (settings) => getOverlayKind(settings.path))} />
          <Breakdown label="Sport" counts={count(rows, (settings) => settings.sport?.toUpperCase() ?? null)} />
          <Breakdown label="Style" counts={count(rows, (settings) => STYLE_LABELS[settings.style ?? ''] ?? settings.style)} />
          <Breakdown label="Layout" counts={count(rows, (settings) => settings.layout)} />
          <Breakdown label="Sound" counts={count(rows, (settings) => (settings.sound === null ? null : yesNo(settings.sound)))} />
        </div>
      ) : null}

      {data ? (
        rows.length ? (
          <div className="admin-table-wrap ops-table-scroll">
            <table className="admin-table ops-users-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Overlay</th>
                  <th>Sport</th>
                  <th>Teams</th>
                  <th>Style</th>
                  <th>Layout</th>
                  <th>Goal animation</th>
                  <th>Clock</th>
                  <th>Sound</th>
                  <th>Last loaded</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((user) => {
                  const settings = user.settings!;
                  return (
                    <tr key={user.id}>
                      <td>
                        {user.channel ? (
                          <a href={`https://www.twitch.tv/${user.channel}`} target="_blank" rel="noreferrer">
                            {user.channel}
                          </a>
                        ) : (
                          <code title={user.installId ?? user.id}>{(user.installId ?? user.id).slice(0, 12)}</code>
                        )}
                        {user.live.length ? <span className="ops-user-live ops-user-sub">Live now</span> : null}
                      </td>
                      <td>{getOverlayKind(settings.path)}</td>
                      <td>{settings.sport?.toUpperCase() ?? '—'}</td>
                      <td>{describeTeams(settings)}</td>
                      <td>{STYLE_LABELS[settings.style ?? ''] ?? settings.style ?? '—'}</td>
                      <td>{settings.layout ?? '—'}</td>
                      <td>{ANIMATION_LABELS[settings.goalAnimation ?? ''] ?? settings.goalAnimation ?? '—'}</td>
                      <td>{yesNo(settings.showClock)}</td>
                      <td>{yesNo(settings.sound)}</td>
                      <td>{formatAge(settings.at, now)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="ops-muted">No setups match.</p>
        )
      ) : null}
    </details>
  );
}
