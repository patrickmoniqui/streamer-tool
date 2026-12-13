import { useEffect, useRef, useState } from 'react';
import { MultiScoreboardCard } from './MultiScoreboardCard';
import { ScoreboardCard } from './ScoreboardCard';
import type { ReplayClipOptions } from './ReplayClip';
import type { DataSnapshot, OverlayConfig, NhlGame } from '../lib/types';

const COMPACT_GAME_ROTATION_MS = 30_000;
/** Compact bar: the old game scrolls up and out for this long, then the next one scrolls in (see styles.css). */
const COMPACT_GAME_SCROLL_MS = 450;

interface SelectedScoreboardCardProps {
  displayMode: DataSnapshot['displayMode'];
  selectedGame: NhlGame | null;
  selectedGames: NhlGame[];
  previousGame?: NhlGame | null;
  nextGame?: NhlGame | null;
  showClock: boolean;
  muted: boolean;
  style: OverlayConfig['style'];
  layout: OverlayConfig['layout'];
  goalAnimation: OverlayConfig['goalAnimation'];
  showCredit: boolean;
  debugGoalFlash?: {
    key: number;
    alignment: 'away' | 'home';
  } | null;
  debugPenalty?: {
    key: number;
    alignment: 'away' | 'home';
  } | null;
  replayClips?: ReplayClipOptions | null;
  debugGameStart?: { key: number } | null;
  className?: string;
  emptyLabel?: string;
}

export function SelectedScoreboardCard({
  displayMode,
  selectedGame,
  selectedGames,
  previousGame = null,
  nextGame = null,
  showClock,
  muted,
  style,
  layout,
  goalAnimation,
  showCredit,
  debugGoalFlash = null,
  debugPenalty = null,
  replayClips = null,
  debugGameStart = null,
  className,
  emptyLabel,
}: SelectedScoreboardCardProps) {
  const [compactGameIndex, setCompactGameIndex] = useState(0);
  const selectedGameIds = selectedGames.map((game) => game.id).join(',');
  const shouldRotateCompactGames =
    layout === 'compact' && displayMode === 'multi' && selectedGames.length > 1;

  useEffect(() => {
    if (!shouldRotateCompactGames) {
      setCompactGameIndex(0);
      return;
    }

    setCompactGameIndex((currentIndex) => currentIndex % selectedGames.length);

    const intervalId = window.setInterval(() => {
      setCompactGameIndex((currentIndex) => (currentIndex + 1) % selectedGames.length);
    }, COMPACT_GAME_ROTATION_MS);

    return () => window.clearInterval(intervalId);
  }, [selectedGameIds, selectedGames.length, shouldRotateCompactGames]);

  const compactGame = shouldRotateCompactGames
    ? selectedGames[compactGameIndex % selectedGames.length] ?? selectedGame
    : selectedGame;
  const shownGame = useCompactGameScroll(layout === 'compact' ? compactGame : null);
  const displayedGame = layout === 'compact' ? shownGame.game : compactGame;
  const swapClassName = shownGame.phase === 'idle' ? '' : `is-game-scrolling is-game-${shownGame.phase}`;

  if (displayMode === 'multi' && selectedGames.length > 1 && !shouldRotateCompactGames) {
    return (
      <MultiScoreboardCard
        primaryGame={selectedGame}
        games={selectedGames}
        showClock={showClock}
        layout={layout}
        style={style}
        goalAnimation={goalAnimation}
        showCredit={showCredit}
        debugGoalFlash={debugGoalFlash}
        className={className}
        emptyLabel={emptyLabel}
      />
    );
  }

  return (
    <ScoreboardCard
      game={displayedGame}
      previousGame={previousGame}
      nextGame={displayedGame?.id === selectedGame?.id ? nextGame : null}
      showClock={showClock}
      muted={muted}
      style={style}
      layout={layout}
      goalAnimation={goalAnimation}
      showCredit={showCredit}
      debugGoalFlash={debugGoalFlash}
      debugPenalty={debugPenalty}
      replayClips={replayClips}
      debugGameStart={debugGameStart}
      className={[className, swapClassName].filter(Boolean).join(' ') || undefined}
      emptyLabel={emptyLabel}
    />
  );
}

type ScrollPhase = 'idle' | 'leaving' | 'entering' | 'arriving';

/**
 * When the compact bar moves to another game (rotation, or auto mode picking a new one),
 * the old game scrolls up and out, then the new one scrolls in from the bottom.
 * Updates to the same game (scores, clock) show right away.
 */
function useCompactGameScroll(game: NhlGame | null): { game: NhlGame | null; phase: ScrollPhase } {
  const [shownId, setShownId] = useState<number | null>(game?.id ?? null);
  const [phase, setPhase] = useState<ScrollPhase>('idle');
  const lastGameRef = useRef<NhlGame | null>(game);

  useEffect(() => {
    const nextId = game?.id ?? null;

    if (nextId === shownId) {
      // Back to the game already on screen mid-scroll: just show it again.
      setPhase('idle');
      return;
    }

    // First game, or no game left: nothing to scroll from.
    if (shownId === null || nextId === null) {
      setShownId(nextId);
      return;
    }

    let frameId = 0;
    setPhase('leaving');
    const leaveId = window.setTimeout(() => {
      // Swap while the content sits below the bar, then let it slide up into place.
      setShownId(nextId);
      setPhase('entering');
      frameId = window.requestAnimationFrame(() => {
        frameId = window.requestAnimationFrame(() => setPhase('arriving'));
      });
    }, COMPACT_GAME_SCROLL_MS);
    const doneId = window.setTimeout(() => setPhase('idle'), COMPACT_GAME_SCROLL_MS * 2 + 50);

    return () => {
      window.clearTimeout(leaveId);
      window.clearTimeout(doneId);
      window.cancelAnimationFrame(frameId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game?.id]);

  if (game && game.id === shownId) {
    lastGameRef.current = game;
  }

  return { game: game && game.id === shownId ? game : lastGameRef.current, phase };
}
