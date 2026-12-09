/**
 * One definition per league: positions, scoring statistics, default scoring
 * and rating weights. Code that differs by sport reads these instead of
 * constants. The NFL definition reproduces the rules in docs/GAME_RULES.md and
 * docs/PRICING_MODEL.md exactly; NCAAM is accepted in D33 (docs/DECISIONS.md).
 */
export interface StatDefinition {
  readonly name: string;
  readonly label: string;
  /** Yardage can be negative or fractional. Every other statistic is a
   * nonnegative whole number of events. */
  readonly signed: boolean;
}

export interface SportDefinition {
  readonly league: string;
  readonly sport: string;
  readonly name: string;
  readonly positions: readonly string[];
  /** Full names of the positions, for display. */
  readonly positionNames: Readonly<Record<string, string>>;
  /** The scoring system's common name, as in "half-PPR fantasy points". */
  readonly scoringName: string;
  readonly stats: readonly StatDefinition[];
  /** Default points per unit of each statistic, keyed by statistic name. */
  readonly scoring: Readonly<Record<string, number>>;
  /** Rating weights, newest observation first. The count is the rating window. */
  readonly weights: readonly number[];
  /** Word for the start of a game, as in "first kickoff" or "first tip-off". */
  readonly gameStart: string;
  /**
   * Who can join the pool. NFL (D23): played in the previous season.
   * NCAAM (D33 item 5): this season, at least `minGames` games played with an
   * average of at least `minAverageMinutes` minutes in them.
   */
  readonly pool:
    | { readonly season: 'PREVIOUS' }
    | {
        readonly season: 'CURRENT';
        readonly minGames: number;
        readonly minAverageMinutes: number;
      };
  /**
   * When a settled week can be published. NFL (D14): Tuesday in America/Chicago.
   * NCAAM (D33 items 2 and 3): as soon as the week's games are final and
   * imported; the next week opens at once.
   */
  readonly publication: 'TUESDAY' | 'WHEN_FINAL';
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export const NFL: SportDefinition = freeze({
  league: 'NFL',
  sport: 'football',
  name: 'NFL',
  positions: ['QB', 'RB', 'WR', 'TE'],
  positionNames: {
    QB: 'Quarterback',
    RB: 'Running back',
    WR: 'Wide receiver',
    TE: 'Tight end',
  },
  scoringName: 'half-PPR',
  stats: [
    { name: 'passing_yards', label: 'Passing yards', signed: true },
    { name: 'passing_touchdowns', label: 'Passing touchdowns', signed: false },
    { name: 'interceptions', label: 'Interceptions', signed: false },
    { name: 'rushing_yards', label: 'Rushing yards', signed: true },
    { name: 'rushing_touchdowns', label: 'Rushing touchdowns', signed: false },
    { name: 'receptions', label: 'Receptions', signed: false },
    { name: 'receiving_yards', label: 'Receiving yards', signed: true },
    {
      name: 'receiving_touchdowns',
      label: 'Receiving touchdowns',
      signed: false,
    },
    { name: 'fumbles_lost', label: 'Fumbles lost', signed: false },
    {
      name: 'two_point_conversions',
      label: 'Two-point conversions',
      signed: false,
    },
  ],
  scoring: {
    passing_yards: 0.04,
    passing_touchdowns: 4,
    interceptions: -2,
    rushing_yards: 0.1,
    rushing_touchdowns: 6,
    receptions: 0.5,
    receiving_yards: 0.1,
    receiving_touchdowns: 6,
    fumbles_lost: -2,
    two_point_conversions: 2,
  },
  weights: [0.5, 0.3, 0.2],
  gameStart: 'kickoff',
  pool: { season: 'PREVIOUS' },
  publication: 'TUESDAY',
});

/** D33: Yahoo/FanDuel scoring and a five-game rating window. */
export const NCAAM: SportDefinition = freeze({
  league: 'NCAAM',
  sport: 'basketball',
  name: "Men's college basketball",
  positions: ['G', 'F', 'C'],
  positionNames: { G: 'Guard', F: 'Forward', C: 'Center' },
  scoringName: 'Yahoo',
  stats: [
    { name: 'points', label: 'Points', signed: false },
    { name: 'rebounds', label: 'Rebounds', signed: false },
    { name: 'assists', label: 'Assists', signed: false },
    { name: 'steals', label: 'Steals', signed: false },
    { name: 'blocks', label: 'Blocks', signed: false },
    { name: 'turnovers', label: 'Turnovers', signed: false },
  ],
  scoring: {
    points: 1,
    rebounds: 1.2,
    assists: 1.5,
    steals: 3,
    blocks: 3,
    turnovers: -1,
  },
  weights: [5 / 15, 4 / 15, 3 / 15, 2 / 15, 1 / 15],
  gameStart: 'tip-off',
  pool: { season: 'CURRENT', minGames: 5, minAverageMinutes: 15 },
  publication: 'WHEN_FINAL',
});

export const SPORTS: readonly SportDefinition[] = Object.freeze([NFL, NCAAM]);

export function sportForLeague(league: string): SportDefinition {
  const sport = SPORTS.find((s) => s.league === league);
  if (!sport) throw new RangeError(`Unsupported league ${league}`);
  return sport;
}

/**
 * The sport whose statistics are exactly the keys of a scoring
 * configuration, or null. A frozen scoring snapshot identifies its sport.
 */
export function sportForScoring(
  scoring: Readonly<Record<string, number>>,
): SportDefinition | null {
  if (scoring === null || typeof scoring !== 'object') return null;
  const keys = Object.keys(scoring);
  return (
    SPORTS.find(
      (sport) =>
        sport.stats.length === keys.length &&
        sport.stats.every((stat) => Object.hasOwn(scoring, stat.name)),
    ) ?? null
  );
}
