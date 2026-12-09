import { NFL, sportForScoring } from '../sports';
import { finite, requireCondition, shareCount } from './validation';

/** The NFL scoring formula (docs/PRICING_MODEL.md). */
export const DEFAULT_SCORING = NFL.scoring as Readonly<
  Record<NflStatName, number>
>;

export type NflStatName =
  | 'passing_yards'
  | 'passing_touchdowns'
  | 'interceptions'
  | 'rushing_yards'
  | 'rushing_touchdowns'
  | 'receptions'
  | 'receiving_yards'
  | 'receiving_touchdowns'
  | 'fumbles_lost'
  | 'two_point_conversions';
/** Raw statistics for one game, keyed by the sport's statistic names. */
export type RawStats = Readonly<Record<string, number>>;
/** Points per statistic. Its keys identify the sport (src/shared/sports.ts). */
export type ScoringConfig = Readonly<Record<string, number>>;
/** NFL statistic names, used by the NFL import contract and statistics table. */
export const STAT_NAMES = Object.freeze(
  NFL.stats.map((stat) => stat.name) as NflStatName[],
);

/** Returns the sport the configuration belongs to, or throws. */
export function validateScoring(config: ScoringConfig) {
  requireCondition(
    config !== null && typeof config === 'object',
    'Scoring configuration is required',
  );
  const sport = sportForScoring(config);
  requireCondition(
    sport !== null,
    'Scoring configuration must contain exactly the supported statistics',
  );
  for (const stat of sport!.stats)
    finite(config[stat.name] as number, `scoring.${stat.name}`);
  return sport!;
}

export function scoreStats(
  stats: RawStats,
  config: ScoringConfig = DEFAULT_SCORING,
) {
  const sport = validateScoring(config);
  requireCondition(
    stats !== null && typeof stats === 'object',
    'Complete raw statistics are required',
  );
  const contributions: Record<string, number> = {};
  let fantasyPoints = 0;
  for (const stat of sport.stats) {
    // A missing statistic is undefined at run time and fails here.
    const value = finite(stats[stat.name] as number, stat.name);
    if (!stat.signed) shareCount(value, stat.name);
    contributions[stat.name] = finite(
      value * config[stat.name]!,
      `contribution.${stat.name}`,
    );
    fantasyPoints = finite(
      fantasyPoints + contributions[stat.name]!,
      'fantasyPoints',
    );
  }
  return { fantasyPoints, contributions, scoring: { ...config } };
}
