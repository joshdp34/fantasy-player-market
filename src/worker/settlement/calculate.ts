import {
  selectObservations,
  rateObservations,
} from '../../shared/engine/history';
import { calculateWeeklyPrice } from '../../shared/engine/pricing';
import { medianEntryPrice } from '../../shared/engine/entry';
import { readImportHistory } from '../imports/service';
import { AuthError } from '../auth/security';
import type { MarketState } from './inputs';
import { followingTuesday, weekSchedule } from './schedule';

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
    state.settings.formulaVersion !== 'fpm-v1'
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
  if (
    [...initialIds].some((id) => !pool.some((p) => p.playerId === id)) ||
    pool.some(
      (p) =>
        !initialIds.has(p.playerId) && !p.addition && p.entrySeason === null,
    ) ||
    pool.some((p) => !['QB', 'RB', 'WR', 'TE'].includes(p.position))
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
  const external = (ids: string[]) =>
    ids.map((id) => id.replace(/^nflverse:/, ''));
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
      week <= (season === state.season ? state.week : 18);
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
    const imported = await readImportHistory(db, source.id, requiredExternal);
    if (season === state.season && week === state.week) {
      currentImportId = source.id;
      const records = imported.records;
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
        requiredExternal.includes(row.player.id),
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
    history.push(
      ...imported.history.filter((entry) => required.includes(entry.playerId)),
    );
  }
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
          const price = state.prices.find((x) => x.playerId === p.playerId);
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
        upperLimitCents: Math.round(state.settings.pricing.maxPrice * 100),
        finalPriceCents: entry.finalPriceCents,
        percentageChange: null,
      };
    }
    const observations = selectObservations(
      history.filter((h) => h.playerId === player.playerId),
      {
        playerId: player.playerId,
        seasons: Array.from(
          { length: state.season - state.initialSeason + 2 },
          (_, index) => state.initialSeason - 1 + index,
        ),
        asOf: new Date(asOf).toISOString(),
      },
      state.settings.scoring,
    );
    const weighted = observations.length
      ? rateObservations(observations, state.settings.pricing.weights)
          .observations
      : [];
    const initial =
      player.entrySeason !== null ||
      state.initial.snapshot.prices.some((p) => p.playerId === player.playerId);
    const previous = state.prices.find((p) => p.playerId === player.playerId);
    const opening = state.ownership.find((p) => p.playerId === player.playerId);
    if (!previous || !opening || !initial)
      throw new AuthError(
        409,
        'SNAPSHOT_INCOMPLETE',
        'A player is missing opening price, ownership or entry provenance.',
      );
    const demand = state.demand.find((p) => p.playerId === player.playerId);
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
    );
    return { playerId: player.playerId, observations: weighted, ...price };
  });
  const portfolios = state.members
    .map((member) => {
      let held = 0n;
      for (const h of state.holdings.filter(
        (h) => h.userId === member.userId,
      )) {
        const price = prices.find((p) => p.playerId === h.playerId);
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
  // Week 18 ends the regular season. A continuous competition then enters the
  // offseason (D17); the next season opens through a separate administrator step.
  const final = state.week === 18;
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
    notBefore: followingTuesday(current.cutoff),
    next: next ? { week: state.week + 1, cutoff: next.cutoff } : null,
    // Written by publication with the price version (D21).
    additions: pool.filter((p) => p.addition).map((p) => p.playerId),
    positionChanges,
    currentImportId,
  };
}
export type SettlementResult = Awaited<ReturnType<typeof calculateSettlement>>;
