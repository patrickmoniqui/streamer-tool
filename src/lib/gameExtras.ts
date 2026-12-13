import { formatPeriodLabel } from './format';
import { LOCALE, t } from './i18n';
import { isFinalGame, isLiveGame, isUpcomingGame } from './gameSelection';
import { isFootballSport } from './sports';
import type { GoalEvent, NhlGame, SituationTeam, TeamRecord } from './types';

export type Alignment = 'away' | 'home';

export interface TeamSituation {
  powerPlay: boolean;
  emptyNet: boolean;
}

const SEPARATOR = ' • ';

function hasDescription(team: SituationTeam | undefined, code: string): boolean {
  return Boolean(team?.situationDescriptions?.some((value) => value.toUpperCase() === code));
}

/**
 * Reads the NHL `situation` block. `situationCode` is four digits:
 * away goalie, away skaters, home skaters, home goalie (e.g. "1451" = home PP).
 */
export function getTeamSituation(game: NhlGame, alignment: Alignment): TeamSituation | null {
  const situation = game.situation;

  if (!situation || game.sport === 'soccer' || !isLiveGame(game) || game.clock?.inIntermission) {
    return null;
  }

  const team = alignment === 'away' ? situation.awayTeam : situation.homeTeam;
  let powerPlay = hasDescription(team, 'PP');
  let emptyNet = hasDescription(team, 'EN');
  const code = situation.situationCode;

  if (code && /^\d{4}$/.test(code)) {
    const [awayGoalie, awaySkaters, homeSkaters, homeGoalie] = code.split('').map(Number);
    const ownGoalie = alignment === 'away' ? awayGoalie : homeGoalie;
    const ownSkaters = alignment === 'away' ? awaySkaters : homeSkaters;
    const otherSkaters = alignment === 'away' ? homeSkaters : awaySkaters;
    const otherGoalie = alignment === 'away' ? homeGoalie : awayGoalie;

    if (!team?.situationDescriptions) {
      // Skater edge with both goalies in is a power play; a pulled goalie is not.
      powerPlay = ownSkaters > otherSkaters && ownGoalie === 1 && otherGoalie === 1;
      emptyNet = ownGoalie === 0;
    }
  }

  return powerPlay || emptyNet ? { powerPlay, emptyNet } : null;
}

/** Which team, if any, is on a power play right now. */
export function getPowerPlayTeam(game: NhlGame): Alignment | null {
  if (getTeamSituation(game, 'home')?.powerPlay) return 'home';
  if (getTeamSituation(game, 'away')?.powerPlay) return 'away';
  return null;
}

/** Extra facts for the small line above the team code: record before the game, shots once it starts. */
export function getTeamFacts(game: NhlGame, team: TeamRecord): string[] {
  if (game.sport === 'soccer') {
    return [];
  }

  if (isFootballSport(game.sport) && isLiveGame(game)) {
    // Only the team with the ball shows the down ("3rd & 4"), which marks possession; the
    // line already separates facts with " • ", so no extra dot.
    const side = team === game.awayTeam ? 'away' : 'home';
    const situation = game.football;
    const down = getShortDownDistance(situation?.downDistance);
    return situation?.possession === side && down ? [down] : [];
  }

  if (isUpcomingGame(game)) {
    return team.record ? [team.record] : [];
  }

  if ((isLiveGame(game) || isFinalGame(game)) && typeof team.sog === 'number') {
    return [t.shotsOnGoal(team.sog)];
  }

  return [];
}

function formatGoalStrength(goal: GoalEvent): string | null {
  if (goal.goalModifier === 'empty-net') return t.goalStrength.en;
  if (goal.goalModifier === 'penalty-shot') return t.goalStrength.ps;
  if (goal.strength === 'pp') return t.goalStrength.pp;
  if (goal.strength === 'sh') return t.goalStrength.sh;
  return null;
}

/** "LAST GOAL • COL C. MAKAR (PP) • 2ND 14:22" */
export function getLastGoalLine(game: NhlGame): string | null {
  if (game.sport === 'soccer' || isUpcomingGame(game)) {
    return null;
  }

  const goals = game.goals ?? [];
  const goal = goals[goals.length - 1];

  if (!goal?.name?.default) {
    return null;
  }

  const strength = formatGoalStrength(goal);
  const period = goal.periodDescriptor
    ? formatPeriodLabel({ ...game, periodDescriptor: goal.periodDescriptor })
    : '';
  const scorer = `${goal.teamAbbrev} ${goal.name.default}${strength ? ` (${strength})` : ''}`;
  const when = [period, goal.timeInPeriod].filter(Boolean).join(' ');

  return [t.lastGoal, scorer, when].filter(Boolean).join(SEPARATOR);
}

/** National TV first; local feeds only when there is no national one. */
export function getTvLine(game: NhlGame): string | null {
  if (game.sport === 'soccer' || !isUpcomingGame(game)) {
    return null;
  }

  const broadcasts = game.tvBroadcasts ?? [];
  const national = broadcasts.filter((broadcast) => broadcast.market === 'N');
  const networks = Array.from(
    new Set((national.length ? national : broadcasts).map((broadcast) => broadcast.network).filter(Boolean)),
  ).slice(0, 3);

  return networks.length ? [t.tv, ...networks].join(SEPARATOR) : null;
}

/** "3rd & 4 at KC 35" -> "3rd & 4". */
function getShortDownDistance(downDistance: string | undefined): string | null {
  return downDistance?.split(/\s+at\s+/i)[0]?.trim() || null;
}

/** Football, live: "3rd & 4 at KC 35 • RED ZONE" for the stacked footer. */
export function getFootballLine(game: NhlGame): string | null {
  const situation = game.football;

  if (!isFootballSport(game.sport) || !isLiveGame(game) || !situation?.downDistance) {
    return null;
  }

  return [situation.downDistance, situation.redZone ? t.redZone : null].filter(Boolean).join(SEPARATOR);
}

/** One-line compact fallback when there is no series or situation to show. */
export function getCompactFacts(game: NhlGame): string | null {
  if (game.sport === 'soccer') {
    return null;
  }

  if (isFootballSport(game.sport) && isLiveGame(game)) {
    // "● KC 3rd & 4"
    const situation = game.football;
    const team = situation?.possession === 'away' ? game.awayTeam : situation?.possession === 'home' ? game.homeTeam : null;
    const down = getShortDownDistance(situation?.downDistance);
    return team ? `● ${team.abbrev}${down ? ` ${down}` : ''}` : null;
  }

  const { awayTeam, homeTeam } = game;

  if (isUpcomingGame(game)) {
    return awayTeam.record && homeTeam.record ? `${awayTeam.record} | ${homeTeam.record}` : null;
  }

  if (typeof awayTeam.sog === 'number' && typeof homeTeam.sog === 'number') {
    return `${t.sog} ${awayTeam.sog}–${homeTeam.sog}`;
  }

  return null;
}

export interface SituationInfo {
  kind: 'power-play' | 'empty-net';
  alignment: Alignment;
  team: TeamRecord;
  /** "5 ON 4", "6 ON 5"; null when the feed gives no counts. */
  strength: string | null;
  /** Power-play time left as the feed last reported it. */
  secondsRemaining: number | null;
}

function getSkaterCounts(game: NhlGame, alignment: Alignment): [number, number] | null {
  const code = game.situation?.situationCode;

  if (code && /^\d{4}$/.test(code)) {
    // Skaters only, so a pulled goalie reads like TV: 6 ON 5.
    const [, awaySkaters, homeSkaters] = code.split('').map(Number);
    return alignment === 'away' ? [awaySkaters, homeSkaters] : [homeSkaters, awaySkaters];
  }

  const own = (alignment === 'away' ? game.situation?.awayTeam : game.situation?.homeTeam)?.strength;
  const other = (alignment === 'away' ? game.situation?.homeTeam : game.situation?.awayTeam)?.strength;
  return typeof own === 'number' && typeof other === 'number' ? [own, other] : null;
}

/** The one situation worth a broadcast-style bar: a power play first, else an empty net. */
export function getSituationInfo(game: NhlGame): SituationInfo | null {
  let found: { alignment: Alignment; situation: TeamSituation } | null = null;

  for (const alignment of ['home', 'away'] as const) {
    const situation = getTeamSituation(game, alignment);
    if (situation && (!found || (situation.powerPlay && !found.situation.powerPlay))) {
      found = { alignment, situation };
    }
  }

  if (!found) {
    return null;
  }

  const counts = getSkaterCounts(game, found.alignment);
  const seconds = game.situation?.secondsRemaining;

  return {
    kind: found.situation.powerPlay ? 'power-play' : 'empty-net',
    alignment: found.alignment,
    team: found.alignment === 'away' ? game.awayTeam : game.homeTeam,
    strength: counts ? t.skatersOn(counts[0], counts[1]) : null,
    secondsRemaining:
      found.situation.powerPlay && typeof seconds === 'number' && seconds > 0 ? seconds : null,
  };
}

/** Full length of the power play, for the draining bar: 2, 4 or 5 minutes. */
export function getPowerPlayLength(secondsRemaining: number): number {
  if (secondsRemaining <= 120) return 120;
  if (secondsRemaining <= 240) return 240;
  return 300;
}

export function formatSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function startOfLocalDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** "TONIGHT 7:00 PM", "TOMORROW 7:00 PM", "TUE 7:00 PM" or "DEC 16, 7:00 PM", in the viewer's time zone. */
export function formatNextGameWhen(game: NhlGame, now = Date.now(), short = false): string {
  const startMs = new Date(game.startTimeUTC).getTime();
  let time = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit' }).format(startMs);

  if (short) {
    // Fit the compact middle section: "7:00 p.m." -> "7 PM"; 24-hour times stay as they are.
    time = time.replace(/([AP])\.M\./i, '$1M').replace(/:00(?=\s?[AP]M)/i, '');
  }
  const days = Math.round((startOfLocalDay(startMs) - startOfLocalDay(now)) / 86_400_000);
  let day: string;

  if (short && days <= 0) {
    return time.toUpperCase();
  } else if (short && days >= 7) {
    return new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric' }).format(startMs).toUpperCase();
  } else if (days <= 0) {
    day = new Date(startMs).getHours() >= 17 ? t.tonight : t.today;
  } else if (days === 1 && !short) {
    day = t.tomorrow;
  } else if (days < 7) {
    day = new Intl.DateTimeFormat(LOCALE, { weekday: 'short' }).format(startMs);
  } else {
    day = `${new Intl.DateTimeFormat(LOCALE, { month: 'short', day: 'numeric' }).format(startMs)},`;
  }

  return `${day} ${time}`.toUpperCase();
}

/** Stacked footer while a final score is up: "NEXT GAME • COL @ BOS • TOMORROW 7:00 PM". */
export function getNextGameLine(nextGame: NhlGame | null, now = Date.now()): string | null {
  if (!nextGame) {
    return null;
  }

  return [
    t.nextGame,
    `${nextGame.awayTeam.abbrev} @ ${nextGame.homeTeam.abbrev}`,
    formatNextGameWhen(nextGame, now),
  ].join(SEPARATOR);
}

/** Compact line under "FINAL", short enough for the middle section: "TUE 7 PM" (shown after "NEXT"). */
export function getCompactNextGame(nextGame: NhlGame | null, now = Date.now()): string | null {
  return nextGame ? formatNextGameWhen(nextGame, now, true) : null;
}
