import { useEffect, useState } from 'react';
import { formatDecimal, formatPercent, formatSavePct, t } from '../lib/i18n';
import type { PregamePlayer, PregameStats, PregameTeamStats } from '../lib/pregame';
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
  /** Player slides: headshots in place of the team logos. */
  awayPhoto?: string | null;
  homePhoto?: string | null;
}

const pct = (value: number | null) => (value === null ? null : formatPercent(value));
const perGame = (value: number | null) => (value === null ? null : formatDecimal(value));
const rank = (value: number | null) => (value === null ? null : t.leagueRank(value));
const streak = (value: string | null) => {
  const match = value?.match(/^([A-Z]+)(\d+)$/);
  return match ? t.streak(match[1], Number(match[2])) : null;
};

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

/** One player per team, with headshot: name big, numbers underneath. */
function playerSlide<P extends PregamePlayer>(
  key: string,
  label: string,
  pick: (team: PregameTeamStats) => P | null | undefined,
  describe: (player: P) => string,
  stats: PregameStats,
): Slide | null {
  const away = pick(stats.away);
  const home = pick(stats.home);
  if (!away || !home) return null;
  const note = (player: P) => [player.number ? `#${player.number}` : null, describe(player)].filter(Boolean).join(' · ');
  return {
    key,
    label,
    away: away.name,
    home: home.name,
    awayNote: note(away),
    homeNote: note(home),
    awayPhoto: away.headshot ?? null,
    homePhoto: home.headshot ?? null,
  };
}

export function buildPregameSlides(stats: PregameStats): Slide[] {
  const { awayWins, homeWins } = stats.series;
  return [
    slide('last10', t.last10, (team) => [team.last10, streak(team.streak)], stats),
    awayWins + homeWins > 0
      ? { key: 'series', label: t.seasonSeries, away: String(awayWins), home: String(homeWins) }
      : null,
    slide('pp', t.powerPlay, (team) => [pct(team.ppPct), rank(team.ppRank)], stats),
    slide('pk', t.pk, (team) => [pct(team.pkPct), rank(team.pkRank)], stats),
    slide('gf', t.goalsForPerGame, (team) => [perGame(team.goalsFor), rank(team.goalsForRank)], stats),
    slide('ga', t.goalsAgainstPerGame, (team) => [perGame(team.goalsAgainst), rank(team.goalsAgainstRank)], stats),
    playerSlide('hot', t.hotLast5, (team) => team.hot, (player) => t.points(player.points), stats),
    playerSlide('scorer', t.topScorer, (team) => team.topScorer, (player) => t.goalsPoints(player.goals, player.points), stats),
    playerSlide(
      'goalie',
      t.goalie,
      (team) => team.goalie,
      (player) => [player.record, player.savePct !== null ? formatSavePct(player.savePct) : null].filter(Boolean).join(' · '),
      stats,
    ),
  ].filter((item): item is Slide => item !== null);
}

/** "Top scorer · season": the qualifier goes on its own smaller line. */
function PregameLabel({ label }: { label: string }) {
  const [main, ...rest] = label.split(' · ');
  return (
    <span className="pregame-label">
      {main}
      {rest.length ? <span className="pregame-label-sub">{rest.join(' · ')}</span> : null}
    </span>
  );
}

function Side({
  team,
  value,
  note,
  side,
  photo,
}: {
  team: TeamRecord;
  value: string;
  note?: string | null;
  side: 'away' | 'home';
  photo?: string | null;
}) {
  const logo = team.logo ?? team.darkLogo;
  const [photoFailed, setPhotoFailed] = useState(false);
  return (
    <span className={`pregame-side pregame-side-${side}`}>
      {photo && !photoFailed ? (
        <span className="pregame-photo">
          <img src={photo} alt="" onError={() => setPhotoFailed(true)} />
          {logo ? <img src={logo} alt={team.abbrev} className="pregame-photo-badge" /> : null}
        </span>
      ) : logo ? (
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
      <div
        key={current.key}
        className={`pregame-slide${current.awayPhoto || current.homePhoto ? ' pregame-slide-player' : ''}`}
      >
        <Side team={game.awayTeam} value={current.away} note={current.awayNote} side="away" photo={current.awayPhoto} />
        <span className="game-start-copy pregame-copy">
          <span className="game-start-kicker">
            <span className="game-start-dot" aria-hidden="true" />
            {t.startingSoon}
          </span>
          <PregameLabel label={current.label} />
        </span>
        <Side team={game.homeTeam} value={current.home} note={current.homeNote} side="home" photo={current.homePhoto} />
      </div>
    </div>
  );
}
