export type AppMode = 'auto' | 'manual';
export type Sport = 'nhl' | 'soccer' | 'nfl' | 'ncaaf' | 'ufl';
export type OverlayStyle = 'broadcast' | 'classic' | 'minimal' | 'arena';
export type OverlayLayout = 'stacked' | 'compact';
export type GoalAnimationStyle = 'logo-storm' | 'jumbotron' | 'logo-rain';
export type SelectionDisplayMode = 'single' | 'multi';

export type TeamChoice = string;

export interface OverlayConfig {
  sport: Sport;
  mode: AppMode;
  style: OverlayStyle;
  layout: OverlayLayout;
  goalAnimation: GoalAnimationStyle;
  teams: TeamChoice[];
  gameId?: number;
  refreshSeconds: number;
  playoffsOnly: boolean;
  showClock: boolean;
  muted: boolean;
  showCredit: boolean;
  unlockToken?: string;
  /** Optional Twitch channel the streamer typed in setup, so the admin page knows whose overlay this is. */
  channel?: string;
}

export interface NamedValue {
  default: string;
  /** NHL feeds add translations for some names (e.g. "Montréal"). */
  fr?: string;
}

export interface ClockState {
  timeRemaining: string;
  secondsRemaining: number;
  running: boolean;
  inIntermission: boolean;
}

export interface PeriodDescriptor {
  number: number;
  periodType: string;
  maxRegulationPeriods?: number;
}

export interface SeriesStatus {
  round?: number;
  seriesAbbrev?: string;
  seriesTitle?: string;
  topSeedTeamAbbrev: string;
  topSeedWins: number;
  bottomSeedTeamAbbrev: string;
  bottomSeedWins: number;
  gameNumberOfSeries?: number;
}

export interface TeamRecord {
  id: number;
  abbrev: string;
  score?: number;
  commonName?: NamedValue;
  placeName?: NamedValue;
  logo?: string;
  darkLogo?: string;
  /** Shots on goal (NHL score feed, live and final games). */
  sog?: number;
  /** Season record such as "19-7-3" (NHL score feed, upcoming games). */
  record?: string;
}

export interface SituationTeam {
  abbrev?: string;
  situationDescriptions?: string[];
  strength?: number;
}

/** Live NHL manpower state, e.g. a power play or an empty net. */
export interface GameSituation {
  homeTeam?: SituationTeam;
  awayTeam?: SituationTeam;
  situationCode?: string;
  timeRemaining?: string;
  secondsRemaining?: number;
}

export interface TvBroadcast {
  id?: number;
  market?: string;
  countryCode?: string;
  network: string;
}

export interface GoalAssist {
  playerId: number;
  name: NamedValue;
  assistsToDate?: number;
}

export interface GoalEvent {
  playerId: number;
  name: NamedValue;
  firstName?: NamedValue;
  lastName?: NamedValue;
  mugshot?: string;
  teamAbbrev: string;
  goalsToDate?: number;
  strength?: string;
  goalModifier?: string;
  timeInPeriod?: string;
  period?: number;
  periodDescriptor?: PeriodDescriptor;
  awayScore: number;
  homeScore: number;
  assists?: GoalAssist[];
  /** NHL video ID of the goal's highlight clip, once posted (minutes after the goal). */
  highlightClip?: number;
  discreteClip?: number;
}

export interface NhlGame {
  id: number;
  sport?: Sport;
  leagueName?: string;
  statusDetail?: string;
  season: number;
  gameType: number;
  gameState: string;
  gameScheduleState?: string;
  gameDate?: string;
  startTimeUTC: string;
  venueTimezone?: string;
  awayTeam: TeamRecord;
  homeTeam: TeamRecord;
  clock?: ClockState | null;
  periodDescriptor?: PeriodDescriptor;
  seriesStatus?: SeriesStatus;
  goals?: GoalEvent[];
  situation?: GameSituation | null;
  tvBroadcasts?: TvBroadcast[];
  /** Football, live: who has the ball and the down, e.g. "3rd & 4 at KC 35". */
  football?: FootballSituation;
}

export interface FootballSituation {
  possession?: 'away' | 'home';
  downDistance?: string;
  redZone?: boolean;
}

export interface ScheduleDay {
  date: string;
  dayAbbrev: string;
  numberOfGames: number;
  games: NhlGame[];
}

export interface ScheduleResponse {
  previousStartDate?: string;
  nextStartDate?: string;
  gameWeek: ScheduleDay[];
}

export interface ScoreResponse {
  currentDate: string;
  prevDate?: string;
  nextDate?: string;
  games: NhlGame[];
}

export interface DataSnapshot {
  games: NhlGame[];
  displayMode: SelectionDisplayMode;
  selectedGame: NhlGame | null;
  selectedGames: NhlGame[];
  schedule: ScheduleResponse | null;
  score: ScoreResponse | null;
}
