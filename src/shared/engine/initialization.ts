import {
  selectObservations,
  rateObservations,
  type GameHistoryEntry,
  type HistoryScope,
} from './history';
import {
  calculateInitialPrice,
  DEFAULT_PRICING,
  FORMULA_VERSION,
  median,
  validatePricingConfig,
  type PricingConfig,
} from './pricing';
import {
  DEFAULT_SCORING,
  validateScoring,
  type ScoringConfig,
} from './scoring';
import { identifier, requireCondition, timestamp } from './validation';

/** A position of the competition's sport (src/shared/sports.ts). */
export type Position = string;

export interface InitializationPlayer {
  readonly playerId: string;
  /** Position at this initialization snapshot, independent of later roster changes. */
  readonly position: Position;
  readonly history: readonly GameHistoryEntry[];
}

export interface InitializationInput {
  readonly snapshotId: string;
  readonly asOf: string;
  readonly seasons: HistoryScope['seasons'];
  /** Caller supplies the entire eligible pool, including players with no history. */
  readonly eligiblePlayers: readonly InitializationPlayer[];
}

// All references in this output were copied or calculated here; never freeze caller objects.
function freezeSnapshot<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}

/** D10: same-position, nonempty historical cohort, frozen at initialization. */
export function initializeMarket(
  input: InitializationInput,
  pricing: PricingConfig = DEFAULT_PRICING,
  scoring: ScoringConfig = DEFAULT_SCORING,
) {
  identifier(input.snapshotId, 'snapshotId');
  timestamp(input.asOf, 'asOf');
  validatePricingConfig(pricing);
  // The scoring snapshot identifies the sport and so its positions.
  const sport = validateScoring(scoring);
  requireCondition(
    input.eligiblePlayers.length > 0,
    'Initialization requires an eligible player pool',
  );
  const seen = new Set<string>();
  const players = input.eligiblePlayers
    .map((player) => {
      identifier(player.playerId, 'playerId');
      requireCondition(
        !seen.has(player.playerId),
        `Duplicate eligible player ${player.playerId}`,
      );
      seen.add(player.playerId);
      requireCondition(
        sport.positions.includes(player.position),
        `Unsupported position for ${player.playerId}`,
      );
      const observations = selectObservations(
        player.history,
        { playerId: player.playerId, seasons: input.seasons, asOf: input.asOf },
        scoring,
        pricing.weights.length,
      );
      const historyRating =
        observations.length > 0
          ? rateObservations(observations, pricing.weights)
          : null;
      return {
        playerId: player.playerId,
        position: player.position,
        historyRating,
      };
    })
    .sort((a, b) =>
      a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0,
    );

  const positions = [
    ...new Set(players.map((player) => player.position)),
  ].sort();
  const positionalMedians = positions.map((position) => {
    const cohort = players
      .filter(
        (player) =>
          player.position === position && player.historyRating !== null,
      )
      .map((player) => ({
        playerId: player.playerId,
        ...player.historyRating!,
      }));
    requireCondition(
      cohort.length > 0,
      `No eligible historical cohort for ${position}; initialization requires administrator review`,
    );
    return {
      position,
      performanceRating: median(
        cohort.map((player) => player.performanceRating),
      ),
      cohort,
    };
  });

  const prices = players.map((player) => {
    const positionalMedian = positionalMedians.find(
      (entry) => entry.position === player.position,
    )!;
    const price = calculateInitialPrice(
      {
        fantasyPointsNewestFirst:
          player.historyRating?.fantasyPointsNewestFirst ?? [],
        ...(player.historyRating === null
          ? {
              fallback: {
                performanceRating: positionalMedian.performanceRating,
                snapshotId: input.snapshotId,
                position: player.position,
              },
            }
          : {}),
      },
      pricing,
    );
    return {
      playerId: player.playerId,
      position: player.position,
      observations: player.historyRating?.observations ?? [],
      ...price,
    };
  });

  return freezeSnapshot({
    snapshotId: input.snapshotId,
    formulaVersion: FORMULA_VERSION,
    asOf: input.asOf,
    seasons: [...input.seasons],
    pricing: { ...pricing, weights: [...pricing.weights] },
    scoring: { ...scoring },
    eligiblePool: players.map(({ playerId, position }) => ({
      playerId,
      position,
    })),
    positionalMedians,
    prices,
  });
}
