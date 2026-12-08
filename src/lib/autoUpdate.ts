import { useEffect, useRef } from 'react';
import { isLiveGame } from './gameSelection';
import type { NhlGame } from './types';

/**
 * Open overlays (OBS browser sources) pick up new deploys on their own: every few
 * minutes they read version.json, and when it names another build they reload at
 * the next quiet moment (no game in live play, no animation on screen).
 */
const CHECK_EVERY_MS = 5 * 60_000;
const QUIET_CHECK_MS = 10_000;
const RELOAD_FLAG = 'overlay-auto-reloaded';
// Animations that must never be cut by a reload.
const BUSY_SELECTOR = '.goal-flash, .goal-flash-scorer, .game-start-flash:not(.pregame-carousel), .replay-clip';

const blockers = new Map<string, () => boolean>();

/** True when this page load is an auto-update reload (read once, at startup). */
export const wasAutoReloaded = (() => {
  try {
    const flagged = sessionStorage.getItem(RELOAD_FLAG) === '1';
    sessionStorage.removeItem(RELOAD_FLAG);
    return flagged;
  } catch {
    return false;
  }
})();

/** While `isBusy()` returns true the overlay won't reload (e.g. a game in live play). */
export function setReloadBlocker(key: string, isBusy: (() => boolean) | null): void {
  if (isBusy) blockers.set(key, isBusy);
  else blockers.delete(key);
}

function isQuiet(): boolean {
  if (document.querySelector(BUSY_SELECTOR)) return false;
  for (const isBusy of blockers.values()) {
    try {
      if (isBusy()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function fetchLatestBuild(): Promise<string | null> {
  try {
    // Assets live in <site>/assets/, so version.json is one folder up from this module.
    const url = new URL('../version.json', import.meta.url);
    url.searchParams.set('t', String(Date.now()));
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) return null;
    const data = (await response.json()) as { build?: unknown };
    return typeof data.build === 'string' && data.build ? data.build : null;
  } catch {
    return null;
  }
}

let started = false;

export function startOverlayAutoUpdate(): void {
  const current = __APP_BUILD_ID__;
  if (started || !current || typeof window === 'undefined') return;
  started = true;
  let waiting = false;

  const reloadWhenQuiet = () => {
    if (isQuiet()) {
      try {
        sessionStorage.setItem(RELOAD_FLAG, '1');
      } catch {
        // Reload anyway; it only counts as one more load in analytics.
      }
      window.location.reload();
      return;
    }
    window.setTimeout(reloadWhenQuiet, QUIET_CHECK_MS);
  };

  const check = async () => {
    if (waiting) return;
    const latest = await fetchLatestBuild();
    if (latest && latest !== current) {
      waiting = true;
      reloadWhenQuiet();
      return;
    }
    // A little jitter so thousands of overlays don't all ask at the same second.
    window.setTimeout(check, CHECK_EVERY_MS + Math.random() * 60_000);
  };

  window.setTimeout(check, CHECK_EVERY_MS * Math.random());
}

/** Holds an update back while any of these games is in live play (intermissions are fine). */
export function useLivePlayReloadBlocker(key: string, games: NhlGame[]): void {
  const latest = useRef(games);
  latest.current = games;

  useEffect(() => {
    setReloadBlocker(key, () => latest.current.some((game) => isLiveGame(game) && !game.clock?.inIntermission));
    return () => setReloadBlocker(key, null);
  }, [key]);
}
