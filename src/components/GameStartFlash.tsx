import { useEffect, useRef, useState } from 'react';
import { isUpcomingGame } from '../lib/gameSelection';
import type { NhlGame, TeamRecord } from '../lib/types';

/**
 * When the pregame countdown reaches zero, the scorebug plays a short
 * "Game starting soon" takeover with both teams, then goes back to normal.
 * It only plays when the overlay was open before the scheduled start, so
 * reloading the overlay after puck time doesn't replay it.
 */
export const GAME_START_FLASH_DURATION_MS = 10_000;

/** Longest wait we arm a timer for; the effect re-arms when the game data changes. */
const MAX_TIMER_MS = 24 * 3_600_000;

export interface GameStartFlashState {
  key: number;
  away: TeamRecord;
  home: TeamRecord;
  sport: NhlGame['sport'];
}

export function useGameStartFlash(
  game: NhlGame | null,
  debug: { key: number } | null = null,
): GameStartFlashState | null {
  const [flash, setFlash] = useState<GameStartFlashState | null>(null);
  const latestGame = useRef(game);
  const playedGames = useRef(new Set<number>());
  latestGame.current = game;

  const gameId = game?.id ?? null;
  const startTime = game?.startTimeUTC ?? null;
  const upcoming = game ? isUpcomingGame(game) : false;

  useEffect(() => {
    if (!gameId || !startTime || !upcoming || playedGames.current.has(gameId)) return;
    const delay = new Date(startTime).getTime() - Date.now();
    if (!Number.isFinite(delay) || delay <= 0 || delay > MAX_TIMER_MS) return;

    const id = window.setTimeout(() => {
      const current = latestGame.current;
      // The game may have gone live, or the overlay moved to another game, while we waited.
      if (!current || current.id !== gameId || !isUpcomingGame(current)) return;
      playedGames.current.add(gameId);
      setFlash({ key: Date.now(), away: current.awayTeam, home: current.homeTeam, sport: current.sport });
    }, delay);

    return () => window.clearTimeout(id);
  }, [gameId, startTime, upcoming]);

  useEffect(() => {
    const current = latestGame.current;
    if (!debug || !current) return;
    setFlash({ key: debug.key, away: current.awayTeam, home: current.homeTeam, sport: current.sport });
    // Only replay when a new debug request comes in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debug]);

  useEffect(() => {
    if (!flash) return;
    const id = window.setTimeout(() => setFlash(null), GAME_START_FLASH_DURATION_MS);
    return () => window.clearTimeout(id);
  }, [flash]);

  return flash;
}

function TeamMark({ team, side }: { team: TeamRecord; side: 'away' | 'home' }) {
  const logo = team.logo ?? team.darkLogo;
  return (
    <span className={`game-start-team game-start-team-${side}`}>
      {logo ? (
        <img src={logo} alt="" className="game-start-logo" />
      ) : (
        <span className="game-start-logo game-start-logo-fallback">{team.abbrev}</span>
      )}
      <span className="game-start-abbrev">{team.abbrev}</span>
    </span>
  );
}

export function GameStartFlash({ flash }: { flash: GameStartFlashState }) {
  return (
    <div className="game-start-flash" role="status" aria-label="Game starting soon">
      <div className="game-start-sweep" aria-hidden="true" />
      <TeamMark team={flash.away} side="away" />
      <div className="game-start-copy">
        <span className="game-start-kicker">
          <span className="game-start-dot" aria-hidden="true" />
          {flash.sport === 'soccer' ? 'Kickoff' : 'Puck drop'}
        </span>
        <span className="game-start-title">Game starting soon</span>
      </div>
      <TeamMark team={flash.home} side="home" />
    </div>
  );
}
