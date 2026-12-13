import { GameStartFlash, useGameStartFlash } from './GameStartFlash';
import { localizedName, t } from '../lib/i18n';
import { PregameCarousel } from './PregameCarousel';
import { PREGAME_PREFETCH_MS, useAwaitingPuckDrop, usePregameStats } from '../lib/pregame';
import { ReplayClipTakeover, useReplayClip, type ReplayClipOptions } from './ReplayClip';
import { useEffect, useMemo, useState } from 'react';
import {
  getCompactSeriesState,
  getUpcomingCountdownDetail,
  getSeriesLine,
  getStatusBadge,
  getStatusDetail,
} from '../lib/format';
import { isFinalGame, isLiveGame, isUpcomingGame } from '../lib/gameSelection';
import { useCreditReveal } from '../lib/useCreditReveal';
import {
  getCompactFacts,
  getFootballLine,
  getCompactNextGame,
  getLastGoalLine,
  getNextGameLine,
  getSituationInfo,
  getTeamFacts,
  type SituationInfo,
  getTvLine,
} from '../lib/gameExtras';
import {
  PENALTY_ALERT_DURATION_MS,
  usePenaltyAlert,
  type PenaltyAlertState,
} from '../lib/usePenaltyAlert';
import { PenaltyAlert } from './PenaltyAlert';
import { CompactSituation, CompactSituationTrack, RowSituation } from './SituationBar';
import { ScorebugCreditWatermark } from './ScorebugCreditWatermark';
import { GoalFlash, type GoalFlashState } from './GoalFlash';
import {
  GOAL_FLASH_DURATION_MS,
  useGoalFlash,
  getScoringFlashLabel,
  useGoalFlashWithScorer,
  useGoalHorn,
} from '../lib/useGoalEffects';
import type {
  GoalAnimationStyle,
  NhlGame,
  OverlayLayout,
  OverlayStyle,
  TeamRecord,
} from '../lib/types';

interface ScoreboardCardProps {
  game: NhlGame | null;
  previousGame?: NhlGame | null;
  /** While a final score is up: the team's next game. */
  nextGame?: NhlGame | null;
  showClock: boolean;
  muted: boolean;
  style: OverlayStyle;
  layout: OverlayLayout;
  goalAnimation: GoalAnimationStyle;
  showCredit: boolean;
  debugGoalFlash?: {
    key: number;
    alignment: 'away' | 'home';
  } | null;
  /** `?debugGameStart=1`: plays the "Game starting soon" animation once. */
  debugGameStart?: { key: number } | null;
  /** `?debugPenalty=away|home`: shows a sample penalty card once. */
  /** Experimental (`?clips=1`): play goal highlight clips in the compact scorebug. */
  replayClips?: ReplayClipOptions | null;
  debugPenalty?: {
    key: number;
    alignment: 'away' | 'home';
  } | null;
  className?: string;
  emptyLabel?: string;
}

const UPCOMING_DETAIL_ROTATION_MS = 10_000;
const UPCOMING_COUNTDOWN_ROTATION_MS = 30_000;
const FOOTER_ROTATION_MS = 8_000;

/** Cycles through footer lines (series, last goal, TV) when there is more than one. */
function useRotatingLine(lines: string[]): string | null {
  const [index, setIndex] = useState(0);
  const signature = lines.join('|');

  useEffect(() => {
    setIndex(0);
    if (lines.length < 2) {
      return;
    }
    const intervalId = window.setInterval(() => {
      setIndex((current) => current + 1);
    }, FOOTER_ROTATION_MS);
    return () => window.clearInterval(intervalId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return lines.length ? lines[index % lines.length] : null;
}

function getTeamName(team: TeamRecord): string {
  return (localizedName(team.commonName) ?? team.abbrev).toUpperCase();
}

function getTeamLocation(team: TeamRecord): string {
  return localizedName(team.placeName)?.toUpperCase() ?? '';
}

function getTeamLogo(team: TeamRecord): string | undefined {
  return team.logo ?? team.darkLogo;
}

function getStatusTone(game: NhlGame): string {
  if (isLiveGame(game)) {
    return game.clock?.inIntermission ? 'intermission' : 'live';
  }

  if (isFinalGame(game)) {
    return 'final';
  }

  return 'upcoming';
}

function TeamRow({
  team,
  score,
  alignment,
  sport,
  facts = [],
  situation = null,
  clockRunning = false,
}: {
  team: TeamRecord;
  score: number;
  alignment: 'away' | 'home';
  sport?: NhlGame['sport'];
  facts?: string[];
  situation?: SituationInfo | null;
  clockRunning?: boolean;
}) {
  const logo = getTeamLogo(team);
  // During a power play the small line gives the skater count instead of shots.
  const location = [getTeamLocation(team), ...(situation?.strength ? [situation.strength] : facts)]
    .filter(Boolean)
    .join(' • ');
  const name = getTeamName(team);
  const imageLabel = sport === 'soccer' ? 'flag' : 'logo';

  return (
    <div className={`scorebug-row scorebug-row-${alignment}`}>
      <div className="team-flag" />
      <div className="team-emblem">
        {logo ? (
          <img
            src={logo}
            alt={`${location || team.abbrev} ${name} ${imageLabel}`}
            className="team-logo"
          />
        ) : (
          <span className="team-logo-fallback">{team.abbrev}</span>
        )}
      </div>
      <div className="team-copy">
        {location ? <span className="team-location">{location}</span> : null}
        <div className="team-line">
          <span className="team-code">{team.abbrev}</span>
          {situation ? (
            <RowSituation info={situation} clockRunning={clockRunning} />
          ) : (
            <span className="team-name">{name}</span>
          )}
        </div>
      </div>
      <div className="team-score-box">
        <span className="team-score">{score}</span>
      </div>
    </div>
  );
}

function CompactTeam({
  team,
  score,
  alignment,
  sport,
  situation = null,
  clockRunning = false,
}: {
  team: TeamRecord;
  score: number;
  alignment: 'away' | 'home';
  sport?: NhlGame['sport'];
  situation?: SituationInfo | null;
  clockRunning?: boolean;
}) {
  const logo = getTeamLogo(team);
  const name = getTeamName(team);
  const imageLabel = sport === 'soccer' ? 'flag' : 'logo';
  const logoSlot = logo ? (
    <img
      src={logo}
      alt={`${team.abbrev} ${imageLabel}`}
      className="compact-team-logo"
    />
  ) : (
    <span className="compact-team-logo-fallback">{team.abbrev}</span>
  );
  const scoreSlot = <div className="compact-team-score">{score}</div>;
  const codeSlot = <span className="compact-team-code">{team.abbrev}</span>;

  return (
    <div className={`compact-team compact-team-${alignment}`} title={name}>
      {alignment === 'away' ? (
        <>
          <div className="compact-team-copy">{logoSlot}</div>
          {codeSlot}
          {scoreSlot}
        </>
      ) : (
        <>
          {scoreSlot}
          {codeSlot}
          <div className="compact-team-copy">{logoSlot}</div>
        </>
      )}
      {situation ? <CompactSituationTrack info={situation} clockRunning={clockRunning} /> : null}
    </div>
  );
}

function getCompactMetaText(game: NhlGame, detail: string): string {
  if (isFinalGame(game)) {
    return detail === t.regulation ? t.final : t.finalWith(detail);
  }

  return detail;
}

function useDisplayedStatusDetail(
  game: NhlGame | null,
  showClock: boolean,
  previousGame: NhlGame | null,
  awaitingPuckDrop = false,
): string {
  const [showPrimaryUpcomingDetail, setShowPrimaryUpcomingDetail] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [liveClockBaseMs, setLiveClockBaseMs] = useState(() => Date.now());
  const gameId = game?.id ?? null;
  const gameState = game?.gameState ?? null;
  const gameStartTime = game?.startTimeUTC ?? null;
  const gameClockSeconds = game?.clock?.secondsRemaining ?? null;
  const gameClockText = game?.clock?.timeRemaining ?? null;
  const previousGameId = previousGame?.id ?? null;
  const previousAwayScore = previousGame?.awayTeam.score ?? null;
  const previousHomeScore = previousGame?.homeTeam.score ?? null;
  const previousStartTime = previousGame?.startTimeUTC ?? null;
  const hasCountdownDetail =
    !!game && isUpcomingGame(game) && !!getUpcomingCountdownDetail(game, now);
  const hasLiveSoccerClock =
    !!game &&
    game.sport === 'soccer' &&
    isLiveGame(game) &&
    showClock &&
    game.clock?.running &&
    !game.clock.inIntermission;
  const canRotatePreviousResult =
    !!game && !!previousGame && isUpcomingGame(game) && !hasCountdownDetail;

  useEffect(() => {
    if (!hasCountdownDetail && !hasLiveSoccerClock) {
      setNow(Date.now());
      return;
    }

    const intervalId = window.setInterval(() => {
      setNow(Date.now());
    }, 1_000);

    return () => window.clearInterval(intervalId);
  }, [hasCountdownDetail, hasLiveSoccerClock, gameId, gameStartTime]);

  useEffect(() => {
    const nextNow = Date.now();
    setLiveClockBaseMs(nextNow);
    setNow(nextNow);
  }, [gameId, gameClockSeconds, gameClockText]);

  useEffect(() => {
    if (!hasCountdownDetail && !canRotatePreviousResult) {
      setShowPrimaryUpcomingDetail(true);
      return;
    }

    setShowPrimaryUpcomingDetail(true);

    const intervalId = window.setInterval(() => {
      setShowPrimaryUpcomingDetail((current) => !current);
    }, hasCountdownDetail ? UPCOMING_COUNTDOWN_ROTATION_MS : UPCOMING_DETAIL_ROTATION_MS);

    return () => window.clearInterval(intervalId);
  }, [
    canRotatePreviousResult,
    gameId,
    gameState,
    gameStartTime,
    hasCountdownDetail,
    previousGameId,
    previousAwayScore,
    previousHomeScore,
    previousStartTime,
  ]);

  if (!game) {
    return '';
  }

  // Past puck time, or "live" with the first period clock still at 20:00.
  if (awaitingPuckDrop) {
    return t.startingSoon;
  }

  if (!isUpcomingGame(game)) {
    return getStatusDetail(game, showClock, previousGame, {
      liveClockOffsetSeconds: hasLiveSoccerClock
        ? Math.floor((now - liveClockBaseMs) / 1_000)
        : 0,
    });
  }

  if (hasCountdownDetail) {
    return showPrimaryUpcomingDetail
      ? getStatusDetail(game, showClock, previousGame, {
          now,
          upcomingDetailMode: 'countdown',
        })
      : getStatusDetail(game, showClock, previousGame, {
          now,
          upcomingDetailMode: 'schedule',
        });
  }

  if (!previousGame) {
    return getStatusDetail(game, showClock, previousGame, {
      now,
      upcomingDetailMode: 'schedule',
    });
  }

  return showPrimaryUpcomingDetail
    ? getStatusDetail(game, showClock, previousGame)
    : getStatusDetail(game, showClock, previousGame, {
        now,
        upcomingDetailMode: 'schedule',
      });
}

export function ScoreboardCard({
  game,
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
  debugGameStart = null,
  replayClips = null,
  className,
  emptyLabel = t.noGameScheduled,
}: ScoreboardCardProps) {
  const gameStartFlash = useGameStartFlash(game, debugGameStart);
  const showCreditReveal = useCreditReveal(showCredit);
  const goalFlash = useGoalFlash(game);
  const replayClip = useReplayClip(layout === 'compact' ? game : null, replayClips);
  const awaitingPuckDrop = useAwaitingPuckDrop(game);
  const statusDetail = useDisplayedStatusDetail(game, showClock, previousGame, awaitingPuckDrop);
  // Fetched from half an hour before puck time so it's ready (and cached) before the rush.
  const startMs = game ? new Date(game.startTimeUTC).getTime() : NaN;
  const nearPuckTime =
    !!game && isUpcomingGame(game) && Number.isFinite(startMs) && startMs - Date.now() <= PREGAME_PREFETCH_MS;
  const pregameStats = usePregameStats(
    game && (game.sport ?? 'nhl') === 'nhl' ? game.id : null,
    awaitingPuckDrop || nearPuckTime,
  );
  const [manualGoalFlash, setManualGoalFlash] = useState<GoalFlashState | null>(null);

  useEffect(() => {
    if (!game || !debugGoalFlash) {
      return;
    }

    setManualGoalFlash({
      key: debugGoalFlash.key,
      gameId: game.id,
      team:
        debugGoalFlash.alignment === 'away' ? game.awayTeam : game.homeTeam,
      alignment: debugGoalFlash.alignment,
      preview: true,
      label: getScoringFlashLabel(game.sport, 7) ?? undefined,
    });
  }, [debugGoalFlash, game]);

  useEffect(() => {
    if (!manualGoalFlash) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setManualGoalFlash((currentGoalFlash) =>
        currentGoalFlash?.key === manualGoalFlash.key ? null : currentGoalFlash,
      );
    }, GOAL_FLASH_DURATION_MS);

    return () => window.clearTimeout(timeoutId);
  }, [manualGoalFlash]);

  const scorerGames = useMemo(() => (game ? [game] : []), [game]);
  const activeGoalFlash = useGoalFlashWithScorer(manualGoalFlash ?? goalFlash, scorerGames);

  useGoalHorn(activeGoalFlash, muted);
  const penaltyAlert = usePenaltyAlert(game);
  const [samplePenalty, setSamplePenalty] = useState<PenaltyAlertState | null>(null);

  useEffect(() => {
    if (!game || !debugPenalty) {
      return;
    }

    const team = debugPenalty.alignment === 'away' ? game.awayTeam : game.homeTeam;
    const other = debugPenalty.alignment === 'away' ? game.homeTeam : game.awayTeam;
    setSamplePenalty({
      key: debugPenalty.key,
      team,
      alignment: debugPenalty.alignment,
      penalty: {
        period: 2,
        periodType: 'REG',
        timeInPeriod: '07:57',
        type: 'MIN',
        duration: 2,
        desc: 'high-sticking',
        team: team.abbrev,
        player: { name: `${team.abbrev} Player`, number: 17 },
        drawnBy: { name: `${other.abbrev} Player`, number: 9 },
        servedBy: null,
      },
    });
    const timeoutId = window.setTimeout(() => setSamplePenalty(null), PENALTY_ALERT_DURATION_MS);
    return () => window.clearTimeout(timeoutId);
    // Only replay when a new debug request comes in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debugPenalty, game?.id]);

  const activePenalty = activeGoalFlash ? null : samplePenalty ?? penaltyAlert;

  const footerLines = game
    ? [getFootballLine(game), getSeriesLine(game), getLastGoalLine(game), getTvLine(game), getNextGameLine(nextGame)].filter(
        (line): line is string => Boolean(line),
      )
    : [];
  const footerText = useRotatingLine(footerLines);

  if (!game) {
    return (
      <div
        className={`scoreboard-card ${className ?? ''}`.trim()}
        data-style={style}
        data-layout={layout}
      >
        <div className="scoreboard-empty">{emptyLabel}</div>
        {activeGoalFlash ? (
          <GoalFlash
            key={activeGoalFlash.key}
            goalFlash={activeGoalFlash}
            animationStyle={goalAnimation}
          />
        ) : null}
        <ScorebugCreditWatermark visible={showCreditReveal} />
      </div>
    );
  }

  const statusTone = awaitingPuckDrop ? 'upcoming' : getStatusTone(game);
  const statusBadge = awaitingPuckDrop ? t.pregame : getStatusBadge(game);
  const isCompact = layout === 'compact';
  const situationInfo = getSituationInfo(game);
  const clockRunning = Boolean(game.clock?.running);
  const compactNextGame = getCompactNextGame(nextGame);
  const compactSeriesState = getCompactSeriesState(game) ?? getCompactFacts(game);

  return (
    <div
      className={`scoreboard-card ${className ?? ''}`.trim()}
      data-style={style}
      data-layout={layout}
      data-sport={game.sport ?? 'nhl'}
    >
      {isCompact ? (
        <>
          <div className="scorebug-compact">
            <CompactTeam
              team={game.awayTeam}
              score={game.awayTeam.score ?? 0}
              alignment="away"
              sport={game.sport}
              situation={situationInfo?.alignment === 'away' ? situationInfo : null}
              clockRunning={clockRunning}
            />
            <div className="compact-meta">
              <div className="compact-meta-detail">
                {getCompactMetaText(game, statusDetail)}
              </div>
              {situationInfo ? (
                <CompactSituation info={situationInfo} clockRunning={clockRunning} />
              ) : compactNextGame ? (
                <div className="compact-meta-series">
                  <span className="compact-next-label">{t.nextShort} </span>
                  {compactNextGame}
                </div>
              ) : compactSeriesState ? (
                <div className="compact-meta-series">{compactSeriesState}</div>
              ) : null}
            </div>
            <CompactTeam
              team={game.homeTeam}
              score={game.homeTeam.score ?? 0}
              alignment="home"
              sport={game.sport}
              situation={situationInfo?.alignment === 'home' ? situationInfo : null}
              clockRunning={clockRunning}
            />
            {replayClip ? <ReplayClipTakeover clip={replayClip} /> : null}
          </div>
        </>
      ) : (
        <>
          <div className="scorebug-header">
            <div className={`status-pill status-pill-${statusTone}`}>
              {statusBadge}
            </div>
            <div className="status-rail" />
            <div className="status-detail">{statusDetail}</div>
          </div>
          <div className="scoreboard-main">
            <TeamRow
              team={game.awayTeam}
              score={game.awayTeam.score ?? 0}
              alignment="away"
              sport={game.sport}
              facts={getTeamFacts(game, game.awayTeam)}
              situation={situationInfo?.alignment === 'away' ? situationInfo : null}
              clockRunning={clockRunning}
            />
            <TeamRow
              team={game.homeTeam}
              score={game.homeTeam.score ?? 0}
              alignment="home"
              sport={game.sport}
              facts={getTeamFacts(game, game.homeTeam)}
              situation={situationInfo?.alignment === 'home' ? situationInfo : null}
              clockRunning={clockRunning}
            />
          </div>
          {footerText ? (
            <div className="scorebug-footer">
              <div className="series-line">{footerText}</div>
            </div>
          ) : null}
        </>
      )}
      {activeGoalFlash ? (
        <GoalFlash
          key={activeGoalFlash.key}
          goalFlash={activeGoalFlash}
          animationStyle={goalAnimation}
        />
      ) : null}
      {activePenalty ? <PenaltyAlert key={activePenalty.key} alert={activePenalty} /> : null}
      {gameStartFlash && !activeGoalFlash ? (
        <GameStartFlash key={gameStartFlash.key} flash={gameStartFlash} />
      ) : awaitingPuckDrop && pregameStats && !activeGoalFlash ? (
        <PregameCarousel game={game} stats={pregameStats} />
      ) : null}
      <ScorebugCreditWatermark visible={showCreditReveal} />
    </div>
  );
}
