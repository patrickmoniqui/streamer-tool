import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../lib/i18n';
import type { GoalEvent, NhlGame } from '../lib/types';

/**
 * Experimental, off by default (`?clips=1`): when the NHL posts a goal's highlight
 * clip (usually a few minutes after the goal), the compact scorebug plays it,
 * muted and cropped to the scorebug's box, then comes back.
 * `?debugClip=<videoId>` plays that clip once to try it.
 */
export interface ReplayClipOptions {
  enabled: boolean;
  debugVideoId: string | null;
}

export interface ReplayClipState {
  key: number;
  videoId: string;
  label: string;
}

// NHL's public video player (the one nhl.com video pages embed).
const NHL_PLAYER_ACCOUNT = '6415718365001';
// NHL's player runs an ad (~15 s) before the clip, so leave room for both.
const REPLAY_CLIP_MS = 60_000;
// Extra player height above and below the picture, so its control bar falls outside the crop.
const PLAYER_CONTROLS_PAD = 80;

function clipLabel(goal: GoalEvent): string {
  const team = typeof goal.teamAbbrev === 'string' ? goal.teamAbbrev : '';
  const name = goal.lastName?.default ?? goal.name?.default ?? '';
  return [team, name.replace(/^[A-Z]\.\s*/, '')].filter(Boolean).join(' · ').toUpperCase();
}

function clipIds(game: NhlGame | null): Array<{ id: string; goal: GoalEvent }> {
  return (game?.goals ?? [])
    .filter((goal) => typeof goal.highlightClip === 'number' && goal.highlightClip > 0)
    .map((goal) => ({ id: String(goal.highlightClip), goal }));
}

/** Clips that show up while the overlay is open, one at a time. Clips already posted at load are skipped. */
export function useReplayClip(game: NhlGame | null, options: ReplayClipOptions | null): ReplayClipState | null {
  const [current, setCurrent] = useState<ReplayClipState | null>(null);
  const queue = useRef<ReplayClipState[]>([]);
  const seen = useRef(new Set<string>());
  const seededGames = useRef(new Set<number>());
  const debugPlayed = useRef(false);
  const enabled = Boolean(options?.enabled || options?.debugVideoId);
  const gameId = game?.id ?? null;
  const clipKey = clipIds(game)
    .map((clip) => clip.id)
    .join(',');

  useEffect(() => {
    if (!enabled || !game) return;

    if (options?.debugVideoId && !debugPlayed.current) {
      debugPlayed.current = true;
      queue.current.push({ key: Date.now(), videoId: options.debugVideoId, label: 'REPLAY' });
    }

    const clips = clipIds(game);
    if (!seededGames.current.has(game.id)) {
      // Don't replay goals that were scored before the overlay opened.
      seededGames.current.add(game.id);
      for (const clip of clips) seen.current.add(clip.id);
    } else {
      for (const clip of clips) {
        if (seen.current.has(clip.id)) continue;
        seen.current.add(clip.id);
        queue.current.push({ key: Date.now() + queue.current.length, videoId: clip.id, label: clipLabel(clip.goal) });
      }
    }

    setCurrent((playing) => playing ?? queue.current.shift() ?? null);
  }, [enabled, gameId, clipKey, options?.debugVideoId]);

  useEffect(() => {
    if (!current) return;
    const id = window.setTimeout(() => setCurrent(queue.current.shift() ?? null), REPLAY_CLIP_MS);
    return () => window.clearTimeout(id);
  }, [current]);

  return enabled ? current : null;
}

/** Fills its positioned parent with the clip, cropped like `object-fit: cover`. */
export function ReplayClipTakeover({ clip }: { clip: ReplayClipState }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setSize({ w: element.offsetWidth, h: element.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  let frame: { width: number; height: number; left: number; top: number } | null = null;
  if (size && size.w > 0 && size.h > 0) {
    const scale = Math.max(size.w / 16, size.h / 9);
    const width = Math.ceil(16 * scale);
    const height = Math.ceil(9 * scale);
    frame = {
      width,
      height: height + PLAYER_CONTROLS_PAD * 2,
      left: (size.w - width) / 2,
      top: (size.h - height) / 2 - PLAYER_CONTROLS_PAD,
    };
  }

  return (
    <div ref={ref} className="replay-clip" aria-label={`Replay ${clip.label}`}>
      {frame ? (
        <iframe
          key={clip.key}
          className="replay-clip-player"
          title="Goal replay"
          src={`https://players.brightcove.net/${NHL_PLAYER_ACCOUNT}/default_default/index.html?videoId=${encodeURIComponent(
            clip.videoId,
          )}&autoplay=true&muted=true&applicationId=nhl`}
          allow="autoplay; encrypted-media"
          style={frame}
        />
      ) : null}
      <span className="replay-clip-tag">
        <span className="replay-clip-badge">{t.replay}</span>
        {clip.label !== 'REPLAY' ? clip.label : null}
      </span>
    </div>
  );
}
