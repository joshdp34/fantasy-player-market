import {
  selectObservations,
  rateObservations,
} from '../../shared/engine/history';
import {
  calculateWeeklyPrice,
  FORMULA_VERSIONS,
  storedUpperLimitCents,
  type FormulaVersion,
} from '../../shared/engine/pricing';
import { medianEntryPrice } from '../../shared/engine/entry';
import { AuthError } from '../auth/security';
import type { MarketState } from './inputs';
import { publicationTime, weekSchedule } from './schedule';
import {
  externalIds,
  internalId,
  positionsFor,
  readWeekImport,
  type WeekImport,
} from './league';

type WeightedObservation = ReturnType<
  typeof rateObservations
>['observations'][number];
/** D21 entry for a player added after initialization. */
interface EntryPrice {
  kind: 'MEDIAN_ENTRY';
  position: string;
  cohort: { playerId: string; priceCents: number }[];
  medianCents: number;
  previousPriceCents: null;
  performanceRating: number;
  targetPrice: number;
  fundamentalPrice: null;
  startingSharesOutstanding: 0;
  sharesBought: 0;
  sharesSold: 0;
  demand: 0;
  demandAdjustment: 0;
  unrestrictedPrice: number;
  lowerLimitCents: number;
  upperLimitCents: number;
  finalPriceCents: number;
  percentageChange: null;
}
export type SettlementPrice = {
  playerId: string;
  observations: WeightedObservation[];
} & (ReturnType<typeof calculateWeeklyPrice> | EntryPrice);

export async function calculateSettlement(
  db: D1Database,
  state: MarketState,
  asOf = Date.now(),
) {
  if (state.cashErrors || state.holdingErrors)
    throw new AuthError(
      409,
      'RECONCILIATION_FAILED',
      'Cash or holdings do not reconcile to transaction history.',
    );
  if (
    state.priceStatus !== 'PUBLISHED' ||
    !FORMULA_VERSIONS.includes(state.settings.formulaVersion)
  )
    throw new AuthError(
      409,
      'PRICES_UNAVAILABLE',
      'Published opening prices and a supported formula are required.',
    );
  if (!state.schedule)
    throw new AuthError(
      409,
      'SCHEDULE_REQUIRED',
      'A complete schedule is required.',
    );
  const current = weekSchedule(state.schedule.data, state.week);
  if (current.games.some((g) => g.status === 'IN_PROGRESS'))
    throw new AuthError(
      409,
      'GAMES_UNFINISHED',
      'Every scheduled game must be final before settlement.',
    );
  // D21: the initial pool stays in the market. Any other player joined
  // through a recorded addition, which carries its position.
  const initialIds = new Set(
    state.initial.snapshot.eligiblePool.map((p) => p.playerId),
  );
  const pool = state.pool;
  const poolIds = new Set(pool.map((p) => p.playerId));
  if (
    [...initialIds].some((id) => !poolIds.has(id)) ||
    pool.some(
      (p) =>
        !initialIds.has(p.playerId) && !p.addition && p.entrySeason === null,
    ) ||
    pool.some((p) => !positionsFor(state.league).includes(p.position))
  )
    throw new AuthError(
      409,
      'POOL_CHANGED',
      'Players join the market only through a recorded addition, and initial players cannot leave it.',
    );
  const order = (season: number, week: number) => season * 100 + week;
  // A player's imported records are required from the week after their entry.
  // Earlier games, before the player was priced, add no observation.
  const requiredIn = (season: number, week: number) =>
    pool
      .filter(
        (p) =>
          !p.addition &&
          (p.entrySeason === null ||
            order(p.entrySeason, p.entryWeek!) < order(season, week)),
      )
      .map((p) => p.playerId);
  const external = (ids: string[]) => externalIds(state.league, ids);
  const history = [...state.initial.history];
  const positions = new Map(pool.map((p) => [p.playerId, p.position]));
  const positionChanges: { playerId: string; position: string }[] = [];
  let currentImportId: string | null = null;
  // Every settled week since initialization contributes history. In a
  // continuous competition this crosses seasons, so the newest three eligible
  // observations can come from the previous season.
  const weeks: { season: number; week: number }[] = [];
  for (let season = state.initialSeason; season <= state.season; season++)
    for (
      let week = season === state.initialSeason ? state.firstWeek : 1;
      week <= (season === state.season ? state.week : state.finalWeek);
      week++
    )
      weeks.push({ season, week });
  for (const { season, week } of weeks) {
    const source = state.imports.find(
      (i) => i.season === season && i.week === week,
    );
    if (!source)
      throw new AuthError(
        409,
        'DATA_MISSING',
        `A complete import is required for ${season} week ${week}.`,
      );
    const required = requiredIn(season, week);
    const requiredExternal = external(required);
    const requiredSet = new Set(required),
      requiredExternalSet = new Set(requiredExternal);
    const imported = await readWeekImport(
      db,
      state.league,
      source.id,
      requiredExternal,
    );
    if (
      season === state.season &&
      week === state.week &&
      imported.league === 'NCAAM'
    ) {
      currentImportId = source.id;
      checkBasketballWeek(imported, current.games, positions, positionChanges);
    } else if (season === state.season && week === state.week) {
      currentImportId = source.id;
      const records = (imported as Extract<WeekImport, { league: 'NFL' }>)
        .records;
      for (const game of current.games) {
        const evidence = records.filter((row) => row.game?.id === game.id);
        if (
          !evidence.length ||
          evidence.some(
            (row) =>
              row.game!.status !== 'FINAL' ||
              row.game!.kickoffAt !== game.kickoffAt ||
              row.game!.homeTeam !== game.homeTeam ||
              row.game!.awayTeam !== game.awayTeam,
          )
        )
          throw new AuthError(
            409,
            'GAMES_UNFINISHED',
            'Every scheduled game needs matching final evidence in the completed import.',
          );
      }
      for (const row of records.filter((row) =>
        requiredExternalSet.has(row.player.id),
      )) {
        if (
          row.participation === 'BYE' &&
          current.games.some((g) =>
            [g.homeTeam, g.awayTeam].includes(row.player.team),
          )
        )
          throw new AuthError(
            409,
            'SCHEDULE_CHANGED',
            'Bye evidence conflicts with the current team schedule.',
          );
        if (
          row.participation === 'NO_GAME' &&
          current.games.some((g) =>
            [g.homeTeam, g.awayTeam].includes(row.player.team),
          )
        )
          throw new AuthError(
            409,
            'SCHEDULE_CHANGED',
            'No-game evidence conflicts with a scheduled team game.',
          );
        // D21: a position change takes effect at the first settled game where
        // the frozen import lists the player at the new position.
        const playerId = `nflverse:${row.player.id}`;
        if (
          row.game !== null &&
          row.player.position !== positions.get(playerId)
        ) {
          positions.set(playerId, row.player.position);
          positionChanges.push({ playerId, position: row.player.position });
        }
      }
      for (const observation of imported.history) {
        const scheduled = current.games.find(
          (g) => g.id === observation.gameId,
        );
        if (!scheduled || scheduled.kickoffAt !== observation.kickoffAt)
          throw new AuthError(
            409,
            'SCHEDULE_CHANGED',
            'Statistics and the current schedule disagree. Import corrected data.',
          );
      }
    }
    for (const entry of imported.history)
      if (requiredSet.has(entry.playerId)) history.push(entry);
  }
  // Lookups by player keep settlement linear in the pool and history size.
  const historyByPlayer = groupBy(history, (h) => h.playerId);
  const priceByPlayer = firstBy(state.prices, (p) => p.playerId),
    ownershipByPlayer = firstBy(state.ownership, (p) => p.playerId),
    demandByPlayer = firstBy(state.demand, (p) => p.playerId),
    initialPriced = new Set(
      state.initial.snapshot.prices.map((p) => p.playerId),
    );
  const medianFor = (position: string) => {
    const median = state.initial.snapshot.positionalMedians.find(
      (p) => p.position === position,
    );
    if (!median)
      throw new AuthError(
        409,
        'SNAPSHOT_INCOMPLETE',
        `Initialization has no positional median rating for ${position}.`,
      );
    return median;
  };
  const prices: SettlementPrice[] = pool.map((player) => {
    const position = positions.get(player.playerId)!;
    if (player.addition) {
      // D21 entry: the median of the active published prices of buy-eligible,
      // unreleased players at the same position. Additions entering now and
      // the entrant itself are not part of the cohort.
      const cohort = pool
        .filter(
          (p) =>
            !p.addition &&
            p.buyEligible === 1 &&
            p.released === 0 &&
            positions.get(p.playerId) === position,
        )
        .flatMap((p) => {
          const price = priceByPlayer.get(p.playerId);
          return price
            ? [{ playerId: p.playerId, priceCents: price.cents }]
            : [];
        });
      if (!cohort.length)
        throw new AuthError(
          409,
          'POSITION_COHORT_EMPTY',
          `No buy-eligible ${position} has a published price, so ${player.playerId} cannot enter. Review the addition.`,
        );
      const entry = medianEntryPrice(cohort);
      return {
        playerId: player.playerId,
        observations: [],
        kind: 'MEDIAN_ENTRY',
        position,
        cohort: entry.cohort,
        medianCents: entry.medianCents,
        previousPriceCents: null,
        performanceRating: medianFor(position).performanceRating,
        targetPrice: entry.medianCents / 100,
        fundamentalPrice: null,
        startingSharesOutstanding: 0,
        sharesBought: 0,
        sharesSold: 0,
        demand: 0,
        demandAdjustment: 0,
        unrestrictedPrice: entry.medianCents / 100,
        lowerLimitCents: Math.round(state.settings.pricing.minPrice * 100),
        upperLimitCents: storedUpperLimitCents(state.settings.pricing),
        finalPriceCents: entry.finalPriceCents,
        percentageChange: null,
      };
    }
    const observations = selectObservations(
      historyByPlayer.get(player.playerId) ?? [],
      {
        playerId: player.playerId,
        seasons: Array.from(
          { length: state.season - state.initialSeason + 2 },
          (_, index) => state.initialSeason - 1 + index,
        ),
        asOf: new Date(asOf).toISOString(),
      },
      state.settings.scoring,
      state.settings.pricing.weights.length,
    );
    const weighted = observations.length
      ? rateObservations(observations, state.settings.pricing.weights)
          .observations
      : [];
    const initial =
      player.entrySeason !== null || initialPriced.has(player.playerId);
    const previous = priceByPlayer.get(player.playerId);
    const opening = ownershipByPlayer.get(player.playerId);
    if (!previous || !opening || !initial)
      throw new AuthError(
        409,
        'SNAPSHOT_INCOMPLETE',
        'A player is missing opening price, ownership or entry provenance.',
      );
    const demand = demandByPlayer.get(player.playerId);
    const price = calculateWeeklyPrice(
      {
        previousPriceCents: previous.cents,
        startingSharesOutstanding: opening.quantity,
        sharesBought: demand?.bought ?? 0,
        sharesSold: demand?.sold ?? 0,
        fantasyPointsNewestFirst: weighted.map((o) => o.fantasyPoints),
        ...(weighted.length
          ? {}
          : {
              fallback: {
                performanceRating: medianFor(position).performanceRating,
                snapshotId: state.initial.snapshot.snapshotId,
                position,
              },
            }),
      },
      state.settings.pricing,
      state.settings.formulaVersion as FormulaVersion,
    );
    return { playerId: player.playerId, observations: weighted, ...price };
  });
  const holdingsByUser = groupBy(state.holdings, (h) => h.userId),
    settledPrices = firstBy(prices, (p) => p.playerId);
  const portfolios = state.members
    .map((member) => {
      let held = 0n;
      for (const h of holdingsByUser.get(member.userId) ?? []) {
        const price = settledPrices.get(h.playerId);
        if (!price)
          throw new AuthError(
            409,
            'VALUATION_MISSING',
            'A held player has no settlement price.',
          );
        held += BigInt(h.quantity) * BigInt(price.finalPriceCents);
      }
      const total = held + BigInt(member.cash);
      if (total > BigInt(Number.MAX_SAFE_INTEGER))
        throw new AuthError(
          409,
          'AMOUNT_OUT_OF_RANGE',
          'Portfolio valuation exceeds the exact amount range.',
        );
      return {
        userId: member.userId,
        cashCents: member.cash,
        holdingsCents: Number(held),
        totalCents: Number(total),
        seasonReturn:
          (Number(total) - member.startingCash) / member.startingCash,
        rank: 0,
      };
    })
    .sort(
      (a, b) => b.totalCents - a.totalCents || a.userId.localeCompare(b.userId),
    );
  portfolios.forEach((member, index) => {
    member.rank =
      index > 0 && member.totalCents === portfolios[index - 1]!.totalCents
        ? portfolios[index - 1]!.rank
        : index + 1;
  });
  // The final week ends the regular season: week 18 for the NFL, the last
  // week with regular-season games for NCAAM (D33). A continuous competition
  // then enters the offseason (D17); the next season opens separately.
  const final = state.week === state.finalWeek;
  const next = final ? null : weekSchedule(state.schedule.data, state.week + 1);
  if (next && next.cutoff >= state.endsAt)
    throw new AuthError(
      409,
      'COMPETITION_END_CONFLICT',
      'The competition end time precedes its remaining regular-season market. Review competition configuration.',
    );
  return {
    asOf,
    prices,
    portfolios,
    notBefore: publicationTime(state.schedule.data, current.cutoff),
    next: next ? { week: state.week + 1, cutoff: next.cutoff } : null,
    // Written by publication with the price version (D21).
    additions: pool.filter((p) => p.addition).map((p) => p.playerId),
    positionChanges,
    currentImportId,
  };
}
export type SettlementResult = Awaited<ReturnType<typeof calculateSettlement>>;

/**
 * NCAAM (D33): the frozen import must cover every game that sets the week,
 * and its games must match the schedule. Readiness already blocks a pool
 * player with an unfinished or unresolved regular-season game.
 */
function checkBasketballWeek(
  imported: Extract<WeekImport, { league: 'NCAAM' }>,
  games: ReturnType<typeof weekSchedule>['games'],
  positions: Map<string, string>,
  positionChanges: { playerId: string; position: string }[],
) {
  const expected = new Set(imported.manifest.expectedGameIds);
  if (games.some((g) => !expected.has(g.id)))
    throw new AuthError(
      409,
      'GAMES_UNFINISHED',
      'The completed import does not cover every scheduled game of the week.',
    );
  const scheduled = new Map(games.map((g) => [g.id, g]));
  for (const record of imported.records) {
    for (const row of record.games) {
      const game = scheduled.get(row.game.id);
      if (
        game &&
        (row.game.kickoffAt !== game.kickoffAt ||
          row.game.homeTeam !== game.homeTeam ||
          row.game.awayTeam !== game.awayTeam)
      )
        throw new AuthError(
          409,
          'SCHEDULE_CHANGED',
          'Statistics and the current schedule disagree. Import corrected data.',
        );
    }
    // D21: a position change takes effect at the first settled week whose
    // frozen import lists the player at the new position with a game.
    const playerId = internalId('NCAAM', record.player.id);
    if (
      record.games.length &&
      record.player.position !== positions.get(playerId)
    ) {
      positions.set(playerId, record.player.position);
      positionChanges.push({ playerId, position: record.player.position });
    }
  }
  for (const observation of imported.history) {
    const game = scheduled.get(observation.gameId.replace(/^espn:/, ''));
    if (!game || game.kickoffAt !== observation.kickoffAt)
      throw new AuthError(
        409,
        'SCHEDULE_CHANGED',
        'Statistics and the current schedule disagree. Import corrected data.',
      );
  }
}
/** Groups items by key, keeping each group in input order. */
function groupBy<T>(items: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}
/** Indexes items by key; like Array.find, the first match wins. */
function firstBy<T>(items: readonly T[], key: (item: T) => string) {
  const index = new Map<string, T>();
  for (const item of items)
    if (!index.has(key(item))) index.set(key(item), item);
  return index;
}
