import { useEffect, useState } from 'react';
import { getApiBaseUrl } from './config';
import { isLiveGame, isUpcomingGame } from './gameSelection';
import type { NhlGame } from './types';

/** How long after puck time an upcoming game may still read "starting soon". */
const STARTING_SOON_WINDOW_MS = 3 * 3_600_000;
const PREGAME_REFRESH_MS = 10 * 60_000;
/** After a failed load: try again soon (30 s, 1 min, 2 min… up to 5 min). */
const PREGAME_RETRY_MS = 30_000;
const PREGAME_RETRY_MAX_MS = 5 * 60_000;
/** Load the numbers this long before puck time, ahead of the rush on the NHL API at start. */
export const PREGAME_PREFETCH_MS = 30 * 60_000;

/**
 * Between the scheduled start and the real puck drop: the feed still says upcoming
 * after puck time, or it already says live but the first period clock hasn't moved.
 */
export function isAwaitingPuckDrop(game: NhlGame, now: number): boolean {
  if (isUpcomingGame(game)) {
    const startMs = new Date(game.startTimeUTC).getTime();
    return Number.isFinite(startMs) && now >= startMs && now - startMs < STARTING_SOON_WINDOW_MS;
  }

  if (!isLiveGame(game) || (game.sport && game.sport !== 'nhl')) return false;
  const clock = game.clock;
  const period = game.periodDescriptor?.number ?? 1;
  return (
    period === 1 &&
    !!clock &&
    !clock.running &&
    !clock.inIntermission &&
    (clock.secondsRemaining === 1_200 || clock.timeRemaining === '20:00') &&
    !game.goals?.length &&
    (game.awayTeam.score ?? 0) === 0 &&
    (game.homeTeam.score ?? 0) === 0
  );
}

export interface PregameTeamStats {
  last10: string | null;
  streak: string | null;
  ppPct: number | null;
  ppRank: number | null;
  pkPct: number | null;
  pkRank: number | null;
  goalsFor: number | null;
  goalsForRank: number | null;
  goalsAgainst: number | null;
  goalsAgainstRank: number | null;
  /** Most points over the last 5 games. */
  hot: (PregamePlayer & { points: number }) | null;
  /** Most points this season. */
  topScorer?: (PregamePlayer & { goals: number; assists: number; points: number }) | null;
  /** The goalie with the most games played (the feed doesn't name tonight's starter). */
  goalie?: (PregamePlayer & { record: string | null; gaa: number | null; savePct: number | null }) | null;
}

export interface PregamePlayer {
  name: string;
  number?: number | null;
  headshot?: string | null;
}

export interface PregameStats {
  gameId: number;
  series: { awayWins: number; homeWins: number };
  away: PregameTeamStats;
  home: PregameTeamStats;
}

/**
 * Loads the matchup numbers while `enabled` (the last half hour before puck time and
 * during "starting soon"). Failed loads retry with backoff; the last good copy is kept.
 */
export function usePregameStats(gameId: number | null, enabled: boolean): PregameStats | null {
  const [stats, setStats] = useState<PregameStats | null>(null);

  useEffect(() => {
    if (!enabled || !gameId) return;
    let cancelled = false;
    let timer = 0;
    let retryMs = PREGAME_RETRY_MS;
    const controller = new AbortController();

    const load = async () => {
      let ok = false;
      try {
        const response = await fetch(`${getApiBaseUrl()}/nhl/pregame/${gameId}`, { signal: controller.signal });
        if (response.ok) {
          const data = (await response.json()) as PregameStats;
          if (!cancelled && data?.gameId === gameId) {
            setStats(data);
            ok = true;
          }
        }
      } catch {
        // Retried below; until then the scorebug shows STARTING SOON without stats.
      }
      if (cancelled) return;
      timer = window.setTimeout(load, ok ? PREGAME_REFRESH_MS : retryMs);
      retryMs = ok ? PREGAME_RETRY_MS : Math.min(retryMs * 2, PREGAME_RETRY_MAX_MS);
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [gameId, enabled]);

  return stats && stats.gameId === gameId ? stats : null;
}

/** `isAwaitingPuckDrop` that also re-renders at the scheduled start time. */
export function useAwaitingPuckDrop(game: NhlGame | null): boolean {
  const [, setTick] = useState(0);
  const gameId = game?.id ?? null;
  const startTime = game?.startTimeUTC ?? null;

  useEffect(() => {
    if (!startTime) return;
    const delay = new Date(startTime).getTime() - Date.now();
    if (!Number.isFinite(delay) || delay <= 0 || delay > 24 * 3_600_000) return;
    const id = window.setTimeout(() => setTick((tick) => tick + 1), delay + 50);
    return () => window.clearTimeout(id);
  }, [gameId, startTime]);

  return game ? DEBUG_PREGAME || isAwaitingPuckDrop(game, Date.now()) : false;
}

/** `?debugPregame=1`: treat the game as about to start, to preview the carousel. */
const DEBUG_PREGAME =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debugPregame') === '1';
