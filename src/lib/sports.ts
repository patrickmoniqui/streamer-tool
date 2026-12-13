import type { Sport } from './types';

/** Football leagues: each is its own sport, since team codes repeat across leagues (MIA). */
export const FOOTBALL_SPORTS = ['nfl', 'ncaaf', 'ufl'] as const;
export type FootballSport = (typeof FOOTBALL_SPORTS)[number];

export function isFootballSport(sport: Sport | null | undefined): sport is FootballSport {
  return (FOOTBALL_SPORTS as readonly string[]).includes(sport ?? '');
}

/** ESPN abbreviations; logos follow ESPN's URL pattern. Teams on a bye week aren't in that week's feed. */
const NFL_TEAMS: Array<[string, string]> = [
  ['ARI', 'Cardinals'], ['ATL', 'Falcons'], ['BAL', 'Ravens'], ['BUF', 'Bills'],
  ['CAR', 'Panthers'], ['CHI', 'Bears'], ['CIN', 'Bengals'], ['CLE', 'Browns'],
  ['DAL', 'Cowboys'], ['DEN', 'Broncos'], ['DET', 'Lions'], ['GB', 'Packers'],
  ['HOU', 'Texans'], ['IND', 'Colts'], ['JAX', 'Jaguars'], ['KC', 'Chiefs'],
  ['LAC', 'Chargers'], ['LAR', 'Rams'], ['LV', 'Raiders'], ['MIA', 'Dolphins'],
  ['MIN', 'Vikings'], ['NE', 'Patriots'], ['NO', 'Saints'], ['NYG', 'Giants'],
  ['NYJ', 'Jets'], ['PHI', 'Eagles'], ['PIT', 'Steelers'], ['SEA', 'Seahawks'],
  ['SF', '49ers'], ['TB', 'Buccaneers'], ['TEN', 'Titans'], ['WSH', 'Commanders'],
];

export const NFL_SELECTABLE_TEAMS = NFL_TEAMS.map(([abbrev, name]) => ({
  abbrev,
  name,
  logo: `https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/${abbrev.toLowerCase()}.png`,
}));
