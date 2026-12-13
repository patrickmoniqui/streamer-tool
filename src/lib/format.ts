import { isFinalGame, isLiveGame } from './gameSelection';
import type { NhlGame } from './types';
import { LOCALE, t } from './i18n';
import { isFootballSport } from './sports';

const UPCOMING_COUNTDOWN_WINDOW_MS = 24 * 60 * 60 * 1_000;

type UpcomingDetailMode = 'default' | 'schedule' | 'countdown';

function formatClockSeconds(totalSeconds: number): string {
  const minutes = Math.max(0, Math.floor(totalSeconds / 60));
  const seconds = Math.max(0, Math.floor(totalSeconds % 60));
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function formatSoccerClockLabel(clockText: string, offsetSeconds = 0): string {
  const normalized = clockText
    .trim()
    .replace(/[’′`]/g, "'")
    .replace(/\s+/g, '')
    .replace(/min(?:ute)?s?$/i, '');

  if (!normalized) {
    return '';
  }

  const timeMatch = normalized.match(/^(\d+):(\d{1,2})$/);

  if (timeMatch) {
    const totalSeconds =
      Number(timeMatch[1]) * 60 + Number(timeMatch[2]) + offsetSeconds;
    return formatClockSeconds(totalSeconds);
  }

  const stoppageMatch = normalized.match(/^(\d+)'?\+(\d+)'?$/);

  if (stoppageMatch) {
    const stoppageSeconds = Number(stoppageMatch[2]) * 60 + offsetSeconds;
    const stoppageMinutes = Math.floor(stoppageSeconds / 60);
    const seconds = Math.floor(stoppageSeconds % 60);
    return `${stoppageMatch[1]}+${stoppageMinutes}:${String(seconds).padStart(2, '0')}`;
  }

  const minuteMatch = normalized.match(/^(\d+)'?$/);

  if (minuteMatch) {
    return formatClockSeconds(Number(minuteMatch[1]) * 60 + offsetSeconds);
  }

  return clockText.toUpperCase();
}

function ordinal(value: number): string {
  return t.ordinal(value);
}

export function formatPeriodLabel(game: NhlGame): string {
  const descriptor = game.periodDescriptor;

  if (!descriptor) {
    return '';
  }

  if (game.sport === 'soccer') {
    if (descriptor.periodType === 'HALFTIME') {
      return t.halfTime;
    }

    if (descriptor.periodType === 'EXTRA_TIME') {
      return t.extraTime;
    }

    if (descriptor.periodType === 'PENALTY_SHOOTOUT') {
      return t.penaltiesShootout;
    }

    return descriptor.number === 1 || descriptor.number === 2 ? t.half(descriptor.number) : '';
  }

  if (isFootballSport(game.sport)) {
    // Quarters 1-4, then overtime periods (college can go to 2OT, 3OT...).
    return descriptor.number > 4 ? t.ot(descriptor.number - 4) : t.quarter(descriptor.number);
  }

  if (descriptor.periodType === 'SO') {
    return t.so;
  }

  if (descriptor.periodType === 'OT') {
    return t.ot(descriptor.number > 4 ? descriptor.number - 3 : 1);
  }

  return ordinal(descriptor.number);
}

export function formatStartTime(isoTime: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(isoTime));
}

export function formatGameDate(isoTime: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    month: 'short',
    day: 'numeric',
  }).format(new Date(isoTime));
}

export function formatGameLabel(game: NhlGame): string {
  const away = game.awayTeam.abbrev;
  const home = game.homeTeam.abbrev;
  const startTime = formatStartTime(game.startTimeUTC);

  return `${away} @ ${home} · ${startTime}`;
}

function formatPreviousResult(previousGame: NhlGame): string | null {
  const awayScore = previousGame.awayTeam.score;
  const homeScore = previousGame.homeTeam.score;

  if (awayScore === undefined || homeScore === undefined) {
    return null;
  }

  const gameDate = formatGameDate(previousGame.startTimeUTC);

  return `${gameDate} • ${previousGame.awayTeam.abbrev} ${awayScore}-${homeScore} ${previousGame.homeTeam.abbrev}`;
}

export function getUpcomingCountdownDetail(
  game: NhlGame,
  now = Date.now(),
): string | null {
  const startTimeMs = new Date(game.startTimeUTC).getTime();
  const diffMs = startTimeMs - now;

  if (diffMs <= 0 || diffMs >= UPCOMING_COUNTDOWN_WINDOW_MS) {
    return null;
  }

  const totalSeconds = Math.max(0, Math.floor(diffMs / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;

  // No padded leading unit: "In 1:05:09", "In 32:24", "In 0:45".
  const ss = String(seconds).padStart(2, '0');
  return t.countdown(hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`);
}

export function getStatusBadge(game: NhlGame): string {
  if (isLiveGame(game)) {
    const clock = game.clock;

    if (clock?.inIntermission) {
      if (isFootballSport(game.sport)) {
        // Short breaks between quarters still read as live; halftime gets its badge.
        return game.periodDescriptor?.number === 2 ? t.halfTime : t.live;
      }

      return t.intermissionShort;
    }

    return t.live;
  }

  if (isFinalGame(game)) {
    return t.final;
  }

  return t.upNext;
}

export function getStatusDetail(
  game: NhlGame,
  showClock: boolean,
  previousGame?: NhlGame | null,
  options: {
    liveClockOffsetSeconds?: number;
    now?: number;
    upcomingDetailMode?: UpcomingDetailMode;
  } = {},
): string {
  if (isLiveGame(game)) {
    const clock = game.clock;
    const period = formatPeriodLabel(game);
    const liveClockOffsetSeconds = Math.max(0, options.liveClockOffsetSeconds ?? 0);

    if (game.sport === 'soccer') {
      if (showClock && clock?.timeRemaining) {
        return formatSoccerClockLabel(clock.timeRemaining, liveClockOffsetSeconds);
      }

      if (showClock && typeof clock?.secondsRemaining === 'number') {
        return formatClockSeconds(clock.secondsRemaining + liveClockOffsetSeconds);
      }

      if (game.statusDetail) {
        return game.statusDetail.toUpperCase();
      }

      return period || t.inProgress;
    }

    if (isFootballSport(game.sport)) {
      const quarter = game.periodDescriptor?.number ?? 0;

      if (clock?.inIntermission) {
        return quarter === 2 ? t.halftimeLong : quarter >= 1 && quarter <= 4 ? t.endOfQuarter(quarter) : period;
      }

      if (showClock && clock?.timeRemaining) {
        return period ? `${period} • ${clock.timeRemaining}` : clock.timeRemaining;
      }

      return period || t.inProgress;
    }

    if (clock?.inIntermission) {
      return period ? t.periodIntermission(period) : t.intermission;
    }

    if (showClock && clock?.timeRemaining) {
      return period ? `${period} • ${clock.timeRemaining}` : clock.timeRemaining;
    }

    return period ? t.periodLabel(period) : t.inProgress;
  }

  if (isFinalGame(game)) {
    if (game.sport === 'soccer') {
      return game.statusDetail?.toUpperCase() ?? t.fullTime;
    }

    if (game.periodDescriptor?.periodType === 'OT') {
      return t.overtime;
    }

    if (game.periodDescriptor?.periodType === 'SO') {
      return t.shootout;
    }

    return t.regulation;
  }

  const upcomingDetailMode = options.upcomingDetailMode ?? 'default';
  const now = options.now ?? Date.now();

  if (upcomingDetailMode === 'countdown') {
    const countdownDetail = getUpcomingCountdownDetail(game, now);

    if (countdownDetail) {
      return countdownDetail;
    }
  }

  if (upcomingDetailMode === 'schedule') {
    return game.statusDetail ?? formatStartTime(game.startTimeUTC);
  }

  const previousResult = previousGame ? formatPreviousResult(previousGame) : null;

  if (previousResult) {
    return previousResult;
  }

  return game.statusDetail ?? formatStartTime(game.startTimeUTC);
}

export function getSeriesLine(game: NhlGame): string | null {
  const series = game.seriesStatus;

  if (!series) {
    return null;
  }

  const parts: string[] = [];

  if (series.seriesAbbrev) {
    parts.push(series.seriesAbbrev);
  }

  if (series.gameNumberOfSeries) {
    parts.push(t.seriesGame(series.gameNumberOfSeries));
  }

  parts.push(
    `${series.topSeedTeamAbbrev} ${series.topSeedWins}-${series.bottomSeedWins} ${series.bottomSeedTeamAbbrev}`,
  );

  return parts.join(' • ');
}

export function getCompactSeriesState(game: NhlGame): string | null {
  const series = game.seriesStatus;

  if (!series) {
    return null;
  }

  if (series.topSeedWins === series.bottomSeedWins) {
    return t.seriesTied(`${series.topSeedWins}-${series.bottomSeedWins}`);
  }

  if (series.topSeedWins > series.bottomSeedWins) {
    return t.seriesLeads(series.topSeedTeamAbbrev, `${series.topSeedWins}-${series.bottomSeedWins}`);
  }

  return t.seriesLeads(series.bottomSeedTeamAbbrev, `${series.bottomSeedWins}-${series.topSeedWins}`);
}
