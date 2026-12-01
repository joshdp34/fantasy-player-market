import { finite, requireCondition, shareCount } from './validation';

export const DEFAULT_SCORING = Object.freeze({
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
});

export type StatName = keyof typeof DEFAULT_SCORING;
export type RawStats = Readonly<Record<StatName, number>>;
export type ScoringConfig = Readonly<Record<StatName, number>>;
export const STAT_NAMES = Object.freeze(
  Object.keys(DEFAULT_SCORING) as StatName[],
);

export function validateScoring(config: ScoringConfig): void {
  requireCondition(
    config !== null && typeof config === 'object',
    'Scoring configuration is required',
  );
  requireCondition(
    Object.keys(config).length === STAT_NAMES.length,
    'Scoring configuration must contain exactly the supported statistics',
  );
  for (const name of STAT_NAMES) finite(config[name], `scoring.${name}`);
}

export function scoreStats(
  stats: RawStats,
  config: ScoringConfig = DEFAULT_SCORING,
) {
  validateScoring(config);
  requireCondition(
    stats !== null && typeof stats === 'object',
    'Complete raw statistics are required',
  );
  const contributions = {} as Record<StatName, number>;
  let fantasyPoints = 0;
  for (const name of STAT_NAMES) {
    const value = finite(stats[name], name);
    if (!name.endsWith('_yards')) shareCount(value, name);
    contributions[name] = finite(value * config[name], `contribution.${name}`);
    fantasyPoints = finite(
      fantasyPoints + contributions[name],
      'fantasyPoints',
    );
  }
  return { fantasyPoints, contributions, scoring: { ...config } };
}
