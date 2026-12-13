/**
 * Overlay text in the viewer's language. OBS browser sources report OBS's own UI
 * language as navigator.language, so the overlay follows the streamer's OBS.
 * `?lang=en|fr` in the overlay URL overrides it. Anything else falls back to English.
 */
export type Lang = 'en' | 'fr';

const SUPPORTED: Lang[] = ['en', 'fr'];

function detectLang(): Lang {
  if (typeof window === 'undefined') return 'en';
  const forced = new URLSearchParams(window.location.search).get('lang')?.toLowerCase().slice(0, 2);
  if (forced && (SUPPORTED as string[]).includes(forced)) return forced as Lang;
  const preferred = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of preferred) {
    const base = tag?.toLowerCase().slice(0, 2);
    if (base && (SUPPORTED as string[]).includes(base)) return base as Lang;
  }
  return 'en';
}

export const LANG: Lang = detectLang();

/** BCP 47 locale for Intl dates and numbers: the browser's own when it matches LANG. */
export const LOCALE: string = (() => {
  if (typeof navigator === 'undefined') return 'en-US';
  const own = navigator.language ?? '';
  if (own.toLowerCase().startsWith(LANG)) return own;
  return LANG === 'fr' ? 'fr-CA' : 'en-US';
})();

const en = {
  live: 'LIVE',
  intermissionShort: 'INT',
  final: 'FINAL',
  upNext: 'UP NEXT',
  pregame: 'PREGAME',
  multi: 'MULTI',
  inProgress: 'IN PROGRESS',
  intermission: 'INTERMISSION',
  periodIntermission: (period: string) => `${period} INTERMISSION`,
  periodLabel: (period: string) => `${period} PERIOD`,
  overtime: 'OVERTIME',
  shootout: 'SHOOTOUT',
  regulation: 'REGULATION',
  finalWith: (detail: string) => `FINAL ${detail}`,
  fullTime: 'FULL TIME',
  startingSoon: 'STARTING SOON',
  gameStartingSoon: 'Game starting soon',
  countdown: (time: string) => `In ${time}`,
  ordinal: (n: number) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`),
  ot: (n: number) => (n > 1 ? `${n}OT` : 'OT'),
  so: 'SO',
  halfTime: 'HT',
  extraTime: 'ET',
  penaltiesShootout: 'PK',
  half: (n: number) => `${n}H`,
  seriesGame: (n: number) => `Game ${n}`,
  seriesTied: (score: string) => `Series tied ${score}`,
  seriesLeads: (team: string, score: string) => `${team} leads ${score}`,
  sog: 'SOG',
  shotsOnGoal: (n: number) => `${n} SOG`,
  lastGoal: 'Last goal',
  tv: 'TV',
  nextGame: 'Next game',
  nextShort: 'Next',
  tonight: 'Tonight',
  today: 'Today',
  tomorrow: 'Tomorrow',
  skatersOn: (own: number, other: number) => `${own} ON ${other}`,
  powerPlay: 'Power play',
  powerPlayShort: 'PP',
  emptyNet: 'Empty net',
  emptyNetShort: 'EMPTY NET',
  goal: 'GOAL!',
  touchdown: 'TOUCHDOWN!',
  fieldGoal: 'FIELD GOAL!',
  quarter: (n: number) => `Q${n}`,
  halftimeLong: 'HALFTIME',
  endOfQuarter: (n: number) => `END OF Q${n}`,
  redZone: 'RED ZONE',
  assists: 'Assists',
  unassisted: 'Unassisted',
  ppg: 'PPG',
  shg: 'SHG',
  eng: 'ENG',
  penaltyShotTag: 'PS',
  goalStrength: { pp: 'PP', sh: 'SH', en: 'EN', ps: 'PS' },
  penalty: 'Penalty',
  penaltyMinor: 'Minor',
  penaltyMajor: 'Major',
  penaltyBenchMinor: 'Bench minor',
  penaltyMisconduct: 'Misconduct',
  penaltyGameMisconduct: 'Game misconduct',
  penaltyMatch: 'Match',
  penaltyShot: 'Penalty shot',
  servedBy: (name: string) => `Served by ${name}`,
  minutes: (n: number) => `${n} MIN`,
  replay: 'Replay',
  noGameScheduled: 'No game scheduled',
  noLiveGames: 'No live games available',
  liveLookIn: 'Live look-in',
  liveGames: (n: number) => `${n} live games`,
  creditBy: 'by',
  last10: 'Last 10 games',
  streak: (type: string, n: number) => `Streak ${type}${n}`,
  seasonSeries: 'Season series',
  pk: 'Penalty kill',
  goalsForPerGame: 'Goals for / game',
  goalsAgainstPerGame: 'Goals against / game',
  hotLast5: 'Hot · last 5 games',
  topScorer: 'Top scorer · season',
  goalie: 'Goalie · season',
  goalsPoints: (goals: number, points: number) => `${goals} G · ${points} PTS`,
  points: (n: number) => `${n} PTS`,
  leagueRank: (n: number) => `#${n} NHL`,
};

type Strings = typeof en;

const fr: Strings = {
  live: 'EN DIRECT',
  intermissionShort: 'ENTR.',
  final: 'FINAL',
  upNext: 'À VENIR',
  pregame: 'AVANT-MATCH',
  multi: 'MULTI',
  inProgress: 'EN COURS',
  intermission: 'ENTRACTE',
  // Entracte is masculine: 1er, not 1re like période.
  periodIntermission: (period: string) => `${period.replace(/^1re/, '1er')} ENTRACTE`,
  periodLabel: (period: string) => `${period} PÉRIODE`,
  overtime: 'PROLONGATION',
  shootout: 'TIRS DE BARRAGE',
  regulation: 'TEMPS RÉGLEMENTAIRE',
  // Short forms so the compact middle section fits.
  finalWith: (detail: string) =>
    detail === 'PROLONGATION' ? 'FINAL (PROL.)' : detail === 'TIRS DE BARRAGE' ? 'FINAL (TB)' : `FINAL – ${detail}`,
  fullTime: 'FIN DU MATCH',
  startingSoon: 'DÉBUT SOUS PEU',
  gameStartingSoon: 'Le match commence bientôt',
  countdown: (time: string) => `Dans ${time}`,
  ordinal: (n: number) => (n === 1 ? '1re' : `${n}e`),
  ot: (n: number) => (n > 1 ? `${n}e PROL.` : 'PROL.'),
  so: 'TB',
  halfTime: 'MI-T',
  extraTime: 'PROL.',
  penaltiesShootout: 'TAB',
  half: (n: number) => `${n}${n === 1 ? 're' : 'e'} MT`,
  seriesGame: (n: number) => `Match ${n}`,
  seriesTied: (score: string) => `Série égale ${score}`,
  seriesLeads: (team: string, score: string) => `${team} mène ${score}`,
  sog: 'TIRS',
  shotsOnGoal: (n: number) => `${n} TIRS`,
  lastGoal: 'Dernier but',
  tv: 'TÉLÉ',
  nextGame: 'Prochain match',
  nextShort: 'Proch.',
  tonight: 'Ce soir',
  today: "Aujourd'hui",
  tomorrow: 'Demain',
  skatersOn: (own: number, other: number) => `${own} CONTRE ${other}`,
  powerPlay: 'Avantage numérique',
  powerPlayShort: 'AN',
  emptyNet: 'Filet désert',
  emptyNetShort: 'FILET DÉSERT',
  goal: 'BUT!',
  touchdown: 'TOUCHÉ!',
  fieldGoal: 'PLACEMENT!',
  quarter: (n: number) => `Q${n}`,
  halftimeLong: 'MI-TEMPS',
  endOfQuarter: (n: number) => `FIN Q${n}`,
  redZone: 'ZONE ROUGE',
  assists: 'Aides',
  unassisted: 'Sans aide',
  ppg: 'AN',
  shg: 'DN',
  eng: 'FD',
  penaltyShotTag: 'TP',
  goalStrength: { pp: 'AN', sh: 'DN', en: 'FD', ps: 'TP' },
  penalty: 'Pénalité',
  penaltyMinor: 'Mineure',
  penaltyMajor: 'Majeure',
  penaltyBenchMinor: 'Mineure de banc',
  penaltyMisconduct: 'Inconduite',
  penaltyGameMisconduct: 'Inconduite de partie',
  penaltyMatch: 'Pénalité de match',
  penaltyShot: 'Tir de pénalité',
  servedBy: (name: string) => `Purgée par ${name}`,
  minutes: (n: number) => `${n} MIN`,
  replay: 'Reprise',
  noGameScheduled: 'Aucun match prévu',
  noLiveGames: 'Aucun match en direct',
  liveLookIn: 'Coup d’œil en direct',
  liveGames: (n: number) => `${n} matchs en direct`,
  creditBy: 'par',
  last10: '10 derniers matchs',
  streak: (type: string, n: number) => `Séquence ${({ W: 'V', L: 'D', OT: 'DP' } as Record<string, string>)[type] ?? type}${n}`,
  seasonSeries: 'Série de la saison',
  pk: 'Désavantage numérique',
  goalsForPerGame: 'Buts pour / match',
  goalsAgainstPerGame: 'Buts contre / match',
  hotLast5: 'En feu · 5 derniers matchs',
  topScorer: 'Meilleur pointeur · saison',
  goalie: 'Gardien · saison',
  goalsPoints: (goals: number, points: number) => `${goals} B · ${points} PTS`,
  points: (n: number) => `${n} PTS`,
  leagueRank: (n: number) => `${n === 1 ? '1er' : `${n}e`} LNH`,
};

/** The overlay's strings in the detected language. */
export const t: Strings = LANG === 'fr' ? fr : en;

/** NHL names come with translations (`{ default, fr }`); use ours when the feed has it. */
export function localizedName(value: { default: string; fr?: string } | undefined): string | undefined {
  if (!value) return undefined;
  return (value as Record<string, string | undefined>)[LANG] ?? value.default;
}

const FR_PENALTIES: Record<string, string> = {
  'boarding': 'mise en échec contre la bande',
  'charging': 'charge',
  'cross-checking': 'double-échec',
  'delay-of-game': 'retarder le match',
  'delaying-game-puck-over-glass': 'retarder le match (rondelle hors jeu)',
  'elbowing': 'coup de coude',
  'embellishment': 'embellissement',
  'fighting': 'bagarre',
  'goaltender-interference': 'obstruction sur le gardien',
  'high-sticking': 'bâton élevé',
  'high-sticking-double-minor': 'bâton élevé (double mineure)',
  'holding': 'retenue',
  'holding-the-stick': 'retenir le bâton',
  'hooking': 'accrocher',
  'interference': 'obstruction',
  'kneeing': 'coup de genou',
  'roughing': 'rudesse',
  'slashing': 'cinglage',
  'too-many-men-on-the-ice': 'trop de joueurs sur la glace',
  'tripping': 'faire trébucher',
  'unsportsmanlike-conduct': 'conduite antisportive',
  'misconduct': 'inconduite',
  'game-misconduct': 'inconduite de partie',
  'instigator': 'instigateur',
  'spearing': 'darder',
  'head-butting': 'coup de tête',
  'clipping': 'mise en échec basse',
  'illegal-check-to-head': 'coup illégal à la tête',
  'unsportsmanlike-conduct-bench': 'conduite antisportive (banc)',
  'abuse-of-officials': 'abus envers les officiels',
  'closing-hand-on-puck': 'refermer la main sur la rondelle',
  'covering-puck-in-crease': 'couvrir la rondelle dans le demi-cercle',
  'throwing-equipment': "lancer de l'équipement",
  'puck-thrown-forward-goalkeeper': 'rondelle lancée vers l’avant (gardien)',
};

/** NHL penalty keys ("high-sticking") as readable text in our language. */
export function penaltyName(descKey: string | null): string | null {
  if (!descKey) return null;
  const key = descKey.toLowerCase();
  if (LANG === 'fr' && FR_PENALTIES[key]) return FR_PENALTIES[key];
  return key.replace(/-/g, ' ');
}

/** "28.6%" / "28,6 %" */
export function formatPercent(value: number): string {
  return new Intl.NumberFormat(LOCALE, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
}

/** Hockey save percentage without the leading zero: ".912" / ",912" */
export function formatSavePct(value: number): string {
  return formatDecimal(value, 3).replace(/^0(?=[.,])/, '');
}

/** "3.45" / "3,45" */
export function formatDecimal(value: number, digits = 2): string {
  return new Intl.NumberFormat(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}
