import { useEffect, useState } from 'react';
import type { PregameStats, PregameTeamStats } from '../lib/pregame';
import type { NhlGame, TeamRecord } from '../lib/types';

/** Each matchup stat stays up this long. */
export const PREGAME_SLIDE_MS = 6_000;

interface Slide {
  key: string;
  label: string;
  away: string;
  home: string;
  awayNote?: string | null;
  homeNote?: string | null;
}

const pct = (value: number | null) => (value === null ? null : `${(value * 100).toFixed(1)}%`);
const perGame = (value: number | null) => (value === null ? null : value.toFixed(2));
const rank = (value: number | null) => (value === null ? null : `#${value} NHL`);

function slide(
  key: string,
  label: string,
  pick: (team: PregameTeamStats) => [string | null, string | null | undefined],
  stats: PregameStats,
): Slide | null {
  const [away, awayNote] = pick(stats.away);
  const [home, homeNote] = pick(stats.home);
  return away && home ? { key, label, away, home, awayNote, homeNote } : null;
}

export function buildPregameSlides(stats: PregameStats): Slide[] {
  const { awayWins, homeWins } = stats.series;
  return [
    slide('last10', 'Last 10 games', (team) => [team.last10, team.streak ? `Streak ${team.streak}` : null], stats),
    awayWins + homeWins > 0
      ? { key: 'series', label: 'Season series', away: String(awayWins), home: String(homeWins) }
      : null,
    slide('pp', 'Power play', (team) => [pct(team.ppPct), rank(team.ppRank)], stats),
    slide('pk', 'Penalty kill', (team) => [pct(team.pkPct), rank(team.pkRank)], stats),
    slide('gf', 'Goals for / game', (team) => [perGame(team.goalsFor), rank(team.goalsForRank)], stats),
    slide('ga', 'Goals against / game', (team) => [perGame(team.goalsAgainst), rank(team.goalsAgainstRank)], stats),
    slide('hot', 'Points · last 5 games', (team) => [team.hot?.name ?? null, team.hot ? `${team.hot.points} PTS` : null], stats),
  ].filter((item): item is Slide => item !== null);
}

function Side({ team, value, note, side }: { team: TeamRecord; value: string; note?: string | null; side: 'away' | 'home' }) {
  const logo = team.logo ?? team.darkLogo;
  return (
    <span className={`pregame-side pregame-side-${side}`}>
      {logo ? (
        <img src={logo} alt={team.abbrev} className="game-start-logo" />
      ) : (
        <span className="game-start-logo game-start-logo-fallback">{team.abbrev}</span>
      )}
      <span className="pregame-value-block">
        <span className="pregame-value">{value}</span>
        {note ? <span className="pregame-note">{note}</span> : null}
      </span>
    </span>
  );
}

/** While the game is about to start: matchup stats, one at a time, in place of the 0-0 scorebug. */
export function PregameCarousel({ game, stats }: { game: NhlGame; stats: PregameStats }) {
  const slides = buildPregameSlides(stats);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (slides.length < 2) return;
    const id = window.setInterval(() => setIndex((current) => current + 1), PREGAME_SLIDE_MS);
    return () => window.clearInterval(id);
  }, [slides.length]);

  if (!slides.length) return null;
  const current = slides[index % slides.length];

  return (
    <div className="game-start-flash pregame-carousel" role="status" aria-live="polite">
      <div key={current.key} className="pregame-slide">
        <Side team={game.awayTeam} value={current.away} note={current.awayNote} side="away" />
        <span className="game-start-copy pregame-copy">
          <span className="game-start-kicker">
            <span className="game-start-dot" aria-hidden="true" />
            Starting soon
          </span>
          <span className="pregame-label">{current.label}</span>
        </span>
        <Side team={game.homeTeam} value={current.home} note={current.homeNote} side="home" />
      </div>
    </div>
  );
}
