import { useEffect, useRef, useState } from 'react';
import { getApiBaseUrl } from './config';
import { getPowerPlayTeam, type Alignment } from './gameExtras';
import type { NhlGame, TeamRecord } from './types';

export interface PenaltyPerson {
  name: string;
  number: number | null;
}

export interface PenaltyDetail {
  period: number | null;
  periodType: string | null;
  timeInPeriod: string | null;
  type: string | null;
  duration: number | null;
  desc: string | null;
  team: string | null;
  player: PenaltyPerson | null;
  drawnBy: PenaltyPerson | null;
  servedBy: string | null;
}

export interface PenaltyAlertState {
  key: number;
  /** The penalized team; the card takes its colour and logo. */
  team: TeamRecord;
  alignment: Alignment;
  penalty: PenaltyDetail;
}

/** How long the card stays up (matches its CSS timeline). */
export const PENALTY_ALERT_DURATION_MS = 9_000;
/** The landing feed can lag the score feed; look once more before giving up. */
const PENALTY_RETRY_MS = 15_000;

function getPenaltyKey(penalty: PenaltyDetail): string {
  return `${penalty.period}-${penalty.timeInPeriod}-${penalty.team}-${penalty.desc}`;
}

async function fetchPenalties(gameId: number, signal: AbortSignal): Promise<PenaltyDetail[]> {
  const response = await fetch(`${getApiBaseUrl()}/nhl/penalties/${gameId}`, {
    signal,
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    return [];
  }

  const body = (await response.json().catch(() => null)) as { penalties?: PenaltyDetail[] } | null;
  return body?.penalties ?? [];
}

/**
 * Shows a penalty card when a power play starts. The score feed only says who
 * is on the power play, so the details are fetched once from the Worker then.
 * A power play already running when the overlay loads is not announced.
 */
export function usePenaltyAlert(game: NhlGame | null): PenaltyAlertState | null {
  const [alert, setAlert] = useState<PenaltyAlertState | null>(null);
  const previousRef = useRef<{ gameId: number; powerPlay: Alignment | null } | null>(null);
  const shownRef = useRef<Set<string>>(new Set());
  const gameRef = useRef(game);
  gameRef.current = game;

  const gameId = game?.id ?? null;
  const powerPlay = game && game.sport !== 'soccer' ? getPowerPlayTeam(game) : null;

  useEffect(() => {
    if (gameId === null) {
      previousRef.current = null;
      return;
    }

    const previous = previousRef.current;
    previousRef.current = { gameId, powerPlay };

    if (!previous || previous.gameId !== gameId) {
      shownRef.current = new Set();
      return;
    }

    if (!powerPlay || previous.powerPlay === powerPlay) {
      return;
    }

    const penalized: Alignment = powerPlay === 'home' ? 'away' : 'home';
    const controller = new AbortController();
    let retryId: number | undefined;

    const look = async (attempt: number) => {
      const current = gameRef.current;
      if (!current || current.id !== gameId) return;
      const team = penalized === 'away' ? current.awayTeam : current.homeTeam;

      try {
        const penalties = await fetchPenalties(gameId, controller.signal);
        const latest = [...penalties].reverse().find((penalty) => penalty.team === team.abbrev);

        if (latest && !shownRef.current.has(getPenaltyKey(latest))) {
          shownRef.current.add(getPenaltyKey(latest));
          setAlert({ key: Date.now(), team, alignment: penalized, penalty: latest });
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
      }

      if (attempt === 0) {
        retryId = window.setTimeout(() => void look(1), PENALTY_RETRY_MS);
      }
    };

    void look(0);

    return () => {
      controller.abort();
      window.clearTimeout(retryId);
    };
  }, [gameId, powerPlay]);

  useEffect(() => {
    if (!alert) return;
    const timeoutId = window.setTimeout(() => {
      setAlert((current) => (current?.key === alert.key ? null : current));
    }, PENALTY_ALERT_DURATION_MS);
    return () => window.clearTimeout(timeoutId);
  }, [alert]);

  return alert;
}
