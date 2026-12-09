import {
  DEFAULT_SCORING,
  scoreStats,
  validateScoring,
  type RawStats,
  type ScoringConfig,
} from './scoring';
import { calculateRating, DEFAULT_PRICING } from './pricing';
import { identifier, requireCondition, timestamp } from './validation';

export interface GameHistoryEntry {
  readonly playerId: string;
  readonly gameId: string;
  readonly season: number;
  readonly seasonType: 'REG' | 'PRE' | 'POST';
  readonly kickoffAt: string;
  readonly completedAt: string | null;
  readonly gameStatus: 'FINAL' | 'PENDING' | 'CANCELLED' | 'BYE';
  readonly participation: 'PLAYED' | 'INACTIVE' | 'DID_NOT_PLAY' | 'UNKNOWN';
  readonly dataComplete: boolean;
  readonly revisionId: string;
  readonly importId: string;
  readonly availableAt: string;
  readonly evidenceIds: readonly string[];
  readonly stats: RawStats | null;
}

export interface HistoryScope {
  readonly playerId: string;
  /** Explicit seasons; preseason initialization uses only the previous regular season. */
  readonly seasons: readonly number[];
  /** Exclusive cutoff, frozen by the caller; the engine never reads the clock. */
  readonly asOf: string;
}

export interface ScoredObservation {
  readonly playerId: string;
  readonly gameId: string;
  readonly season: number;
  readonly kickoffAt: string;
  readonly completedAt: string;
  readonly revisionId: string;
  readonly importId: string;
  readonly availableAt: string;
  readonly evidenceIds: readonly string[];
  readonly participation: 'PLAYED' | 'INACTIVE' | 'DID_NOT_PLAY';
  readonly fantasyPoints: number;
  readonly contributions: ReturnType<typeof scoreStats>['contributions'] | null;
}

/**
 * Input must be a complete per-player schedule with one frozen source revision
 * per game. Returns the newest `count` eligible observations, newest first;
 * pass the rating weights' length (three for the NFL, five for D33).
 */
export function selectObservations(
  entries: readonly GameHistoryEntry[],
  scope: HistoryScope,
  scoring: ScoringConfig = DEFAULT_SCORING,
  count: number = DEFAULT_PRICING.weights.length,
): ScoredObservation[] {
  validateScoring(scoring);
  requireCondition(
    Number.isSafeInteger(count) && count > 0,
    'The observation count must be a positive whole number',
  );
  identifier(scope.playerId, 'playerId');
  requireCondition(
    Array.isArray(scope.seasons) &&
      scope.seasons.length > 0 &&
      scope.seasons.every(
        (season) => Number.isSafeInteger(season) && season > 0,
      ),
    'Explicit positive history seasons are required',
  );
  const cutoff = timestamp(scope.asOf, 'asOf');
  const seen = new Set<string>();
  const observations: ScoredObservation[] = [];
  for (const entry of entries) {
    requireCondition(
      entry.playerId === scope.playerId,
      'History contains another player',
    );
    if (!scope.seasons.includes(entry.season) || entry.seasonType !== 'REG')
      continue;
    identifier(entry.gameId, 'gameId');
    requireCondition(
      !seen.has(entry.gameId),
      `Duplicate game ${entry.gameId}; select one source revision before scoring`,
    );
    seen.add(entry.gameId);
    const kickoff = timestamp(entry.kickoffAt, `${entry.gameId} kickoffAt`);
    if (kickoff >= cutoff || entry.gameStatus === 'BYE') continue;
    requireCondition(
      entry.gameStatus === 'FINAL',
      `Game ${entry.gameId} is not final; settlement requires resolution`,
    );
    requireCondition(
      entry.completedAt !== null,
      `Game ${entry.gameId} has no completion timestamp`,
    );
    const completed = timestamp(
      entry.completedAt,
      `${entry.gameId} completedAt`,
    );
    requireCondition(
      completed >= kickoff,
      `Game ${entry.gameId} completed before kickoff`,
    );
    // A game that finishes at/after initialization cannot enter its starting history.
    if (completed >= cutoff) continue;
    identifier(entry.revisionId, 'revisionId');
    identifier(entry.importId, 'importId');
    const available = timestamp(
      entry.availableAt,
      `${entry.gameId} availableAt`,
    );
    requireCondition(
      available >= completed && available < cutoff,
      `Game ${entry.gameId} needs a source revision available before the cutoff`,
    );
    requireCondition(
      entry.dataComplete === true,
      `Incomplete data for game ${entry.gameId}`,
    );
    requireCondition(
      Array.isArray(entry.evidenceIds) && entry.evidenceIds.length > 0,
      `Participation evidence is required for game ${entry.gameId}`,
    );
    for (const evidence of entry.evidenceIds)
      identifier(evidence, 'evidenceId');
    requireCondition(
      entry.participation === 'PLAYED' ||
        entry.participation === 'INACTIVE' ||
        entry.participation === 'DID_NOT_PLAY',
      `Unresolved participation for game ${entry.gameId}: ${entry.participation}`,
    );
    let scored: ReturnType<typeof scoreStats> | null = null;
    if (entry.participation === 'PLAYED') {
      requireCondition(
        entry.stats !== null,
        `Missing raw statistics for game ${entry.gameId}`,
      );
      scored = scoreStats(entry.stats, scoring);
    } else if (entry.stats !== null) {
      scoreStats(entry.stats, scoring);
      requireCondition(
        Object.values(entry.stats).every((value) => value === 0),
        `Inactive game ${entry.gameId} contains nonzero statistics`,
      );
    }
    observations.push({
      playerId: entry.playerId,
      gameId: entry.gameId,
      season: entry.season,
      kickoffAt: entry.kickoffAt,
      completedAt: entry.completedAt,
      revisionId: entry.revisionId,
      importId: entry.importId,
      availableAt: entry.availableAt,
      evidenceIds: [...entry.evidenceIds],
      participation: entry.participation,
      fantasyPoints: scored?.fantasyPoints ?? 0,
      contributions: scored ? { ...scored.contributions } : null,
    });
  }
  return observations
    .sort(
      (a, b) =>
        timestamp(b.kickoffAt, 'kickoffAt') -
          timestamp(a.kickoffAt, 'kickoffAt') ||
        a.gameId.localeCompare(b.gameId),
    )
    .slice(0, count);
}

export function rateObservations(
  observations: readonly ScoredObservation[],
  weights: readonly number[] = DEFAULT_PRICING.weights,
) {
  requireCondition(
    observations.length > 0,
    'No observations: calculate a positional fallback separately',
  );
  const rating = calculateRating(
    observations.map((observation) => observation.fantasyPoints),
    weights,
  );
  return {
    ...rating,
    observations: observations.map((observation, index) => ({
      ...observation,
      evidenceIds: [...observation.evidenceIds],
      contributions: observation.contributions
        ? { ...observation.contributions }
        : null,
      effectiveWeight: rating.effectiveWeights[index]!,
    })),
  };
}
