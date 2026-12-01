import {
  initializeMarket,
  type Position,
} from '../../shared/engine/initialization';
import type { GameHistoryEntry } from '../../shared/engine/history';
import type { PricingConfig } from '../../shared/engine/pricing';
import type { ScoringConfig } from '../../shared/engine/scoring';
import { AuthError } from '../auth/security';
import { readImportHistory } from '../imports/service';
import { partStatements, readStoredJson } from '../db/parts';
import { latestSchedule, scheduleExpiry, weekSchedule } from './schedule';

const initialStateSql = `SELECT json_object('status',c.status,'season',c.season,'startsAt',c.starts_at,'endsAt',c.ends_at,'settingsVersion',c.active_settings_version,
 'priceVersionId',c.active_price_version_id,'periodId',c.current_period_id,
 'settings',json((SELECT json_object('formula',s.formula_version,'scoring',s.fantasy_scoring_json,'base',s.base_price_cents,'multiplier',s.performance_multiplier,'alpha',s.smoothing_alpha,'lambda',s.demand_lambda,'liquidity',s.liquidity_parameter,'change',s.maximum_weekly_change,'min',s.minimum_price_cents,'max',s.maximum_price_cents,'w1',s.performance_weight_1,'w2',s.performance_weight_2,'w3',s.performance_weight_3) FROM competition_settings s WHERE s.competition_id=c.id AND s.version=c.active_settings_version)),
 'pool',json((SELECT json_group_array(json_object('playerId',a.id,'position',a.position)) FROM (SELECT p.id,p.position FROM competition_players cp JOIN players p ON p.id=cp.player_id WHERE cp.competition_id=c.id ORDER BY p.id) a)),
 'scheduleId',(SELECT id FROM schedule_snapshots WHERE season=c.season ORDER BY retrieved_at DESC,id DESC LIMIT 1),
 'tradeCount',(SELECT COUNT(*) FROM trades WHERE competition_id=c.id),'holdingCount',(SELECT COUNT(*) FROM holdings WHERE competition_id=c.id AND quantity>0)) AS body FROM competitions c WHERE c.id=?`;
interface InitialState {
  status: string;
  season: number;
  startsAt: number;
  endsAt: number;
  settingsVersion: number;
  priceVersionId: string | null;
  periodId: string | null;
  pool: { playerId: string; position: Position }[];
  scheduleId: string;
  tradeCount: number;
  holdingCount: number;
}
export interface InitializationRequest {
  week: number;
  historyImportIds: string[];
  noHistory: { playerId: string; reference: string; reason: string }[];
}
interface InitialResult {
  snapshot: ReturnType<typeof initializeMarket>;
  history: GameHistoryEntry[];
  request: InitializationRequest;
  cutoff: number;
  expires: number;
}
/** D27: the week whose cutoff has passed while the next week's has not. */
export function isCurrentWeek(
  schedule: Parameters<typeof weekSchedule>[0],
  week: number,
  now: number,
) {
  if (weekSchedule(schedule, week).cutoff > now) return false;
  return week === 18 || weekSchedule(schedule, week + 1).cutoff > now;
}
/** D24: `season:week` keys initialization needs for an opening week. */
export function requiredHistoryWeeks(season: number, openingWeek: number) {
  return [
    ...Array.from({ length: 18 }, (_, i) => `${season - 1}:${i + 1}`),
    ...Array.from({ length: openingWeek - 1 }, (_, i) => `${season}:${i + 1}`),
  ];
}
export async function prepareInitialization(
  db: D1Database,
  competitionId: string,
  request: InitializationRequest,
) {
  const raw = await db
    .prepare(initialStateSql)
    .bind(competitionId)
    .first<{ body: string }>();
  if (!raw) throw new AuthError(404, 'NOT_FOUND', 'Competition not found.');
  const state = JSON.parse(raw.body) as InitialState;
  if (
    state.status !== 'DRAFT' ||
    state.priceVersionId ||
    state.periodId ||
    state.tradeCount ||
    state.holdingCount ||
    !state.pool.length
  )
    throw new AuthError(
      409,
      'INITIALIZATION_UNAVAILABLE',
      'Initialization requires a draft competition with an eligible pool and no market or trades.',
    );
  const settings = await db
    .prepare(
      'SELECT * FROM competition_settings WHERE competition_id=? AND version=?',
    )
    .bind(competitionId, state.settingsVersion)
    .first<Record<string, number | string>>();
  if (!settings)
    throw new AuthError(
      409,
      'SETTINGS_REQUIRED',
      'An active settings version is required.',
    );
  const pricing: PricingConfig = {
    weights: [
      Number(settings.performance_weight_1),
      Number(settings.performance_weight_2),
      Number(settings.performance_weight_3),
    ],
    basePrice: Number(settings.base_price_cents) / 100,
    performanceMultiplier: Number(settings.performance_multiplier),
    alpha: Number(settings.smoothing_alpha),
    lambda: Number(settings.demand_lambda),
    liquidityFloor: Number(settings.liquidity_parameter),
    maxWeeklyChange: Number(settings.maximum_weekly_change),
    minPrice: Number(settings.minimum_price_cents) / 100,
    maxPrice: Number(settings.maximum_price_cents) / 100,
  };
  const scoring = JSON.parse(
    String(settings.fantasy_scoring_json),
  ) as ScoringConfig;
  const schedule = await latestSchedule(db, state.season),
    week = weekSchedule(schedule.data, request.week);
  if (
    week.cutoff <= Date.now() &&
    !isCurrentWeek(schedule.data, request.week, Date.now())
  )
    throw new AuthError(
      409,
      'INITIALIZATION_UNAVAILABLE',
      'Choose the current week or a week whose cutoff is still ahead.',
    );
  if (schedule.id !== state.scheduleId || week.cutoff >= state.endsAt)
    throw new AuthError(
      409,
      'SCHEDULE_CHANGED',
      'Review competition dates and prepare against the current schedule.',
    );
  if (
    new Set(request.noHistory.map((p) => p.playerId)).size !==
      request.noHistory.length ||
    request.noHistory.some(
      (p) => !state.pool.some((a) => a.playerId === p.playerId),
    )
  )
    throw new AuthError(
      400,
      'INVALID_INPUT',
      'No-history attestations must identify distinct eligible players.',
    );
  // D24: history is every week of the preceding regular season plus every
  // current-season week before the opening week.
  const required = requiredHistoryWeeks(state.season, request.week);
  const history: GameHistoryEntry[] = [];
  const seenWeeks = new Set<string>();
  const historicalIds = state.pool
    .filter((p) => !request.noHistory.some((n) => n.playerId === p.playerId))
    .map((p) => p.playerId.replace(/^nflverse:/, ''));
  for (const id of request.historyImportIds) {
    const imported = await readImportHistory(db, id, historicalIds);
    const manifest = imported.manifest,
      key = `${manifest.season}:${manifest.week}`;
    if (!required.includes(key) || seenWeeks.has(key))
      throw new AuthError(
        400,
        'INVALID_HISTORY',
        'Use one revision per week from the preceding regular season and the current season before the opening week.',
      );
    seenWeeks.add(key);
    history.push(...imported.history);
    for (const absent of request.noHistory) {
      const evidence = imported.records.find(
        (row) => `nflverse:${row.player.id}` === absent.playerId,
      );
      if (evidence && evidence.game !== null)
        throw new AuthError(
          409,
          'HISTORY_CONTRADICTION',
          'A no-history attestation conflicts with imported game evidence.',
        );
    }
  }
  if (seenWeeks.size !== required.length)
    throw new AuthError(
      409,
      'HISTORY_INCOMPLETE',
      `Provide all 18 weeks of the ${state.season - 1} regular season${request.week > 1 ? ` and ${state.season} weeks 1 to ${request.week - 1}` : ''}; omitted weeks cannot imply no history.`,
    );
  const id = crypto.randomUUID();
  const snapshot = initializeMarket(
    {
      snapshotId: id,
      // History stops before the opening week (D24). For a market opened
      // after that week's cutoff (D27), revisions retrieved since still count.
      asOf: new Date(Date.now()).toISOString(),
      seasons:
        request.week > 1
          ? [state.season - 1, state.season]
          : [state.season - 1],
      eligiblePlayers: state.pool.map((p) => ({
        ...p,
        history: history.filter((h) => h.playerId === p.playerId),
      })),
    },
    pricing,
    scoring,
  );
  const result: InitialResult = {
    snapshot,
    // Older preseason games cannot return to the newest-three window. Their
    // complete imports remain immutable; keep only the selected raw history here.
    history: history.filter((entry) =>
      snapshot.prices.some((player) =>
        player.observations.some(
          (observation) => observation.revisionId === entry.revisionId,
        ),
      ),
    ),
    request,
    cutoff: week.cutoff,
    expires: scheduleExpiry(schedule.data, week.cutoff),
  };
  // The full result can exceed D1's 2 MB value limit (migration 0017).
  const stored = partStatements(
    db,
    'INITIALIZATION_PREVIEW',
    id,
    JSON.stringify(result),
  );
  await db.batch([
    db
      .prepare(
        'INSERT INTO initialization_previews(id,competition_id,state_json,result_json) VALUES(?,?,?,?)',
      )
      .bind(
        id,
        competitionId,
        raw.body,
        JSON.stringify({
          request: { week: request.week },
          cutoff: result.cutoff,
          expires: result.expires,
          playerCount: snapshot.prices.length,
          stored: stored.ref,
        }),
      ),
    ...stored.statements,
  ]);
  return { id, result };
}
export async function publishInitialization(
  db: D1Database,
  competitionId: string,
  id: string,
  actor: string,
  reason: string,
) {
  const existing = await db
    .prepare(
      'SELECT body_json FROM market_initializations WHERE competition_id=?',
    )
    .bind(competitionId)
    .first<{ body_json: string }>();
  if (existing && JSON.parse(existing.body_json).snapshot.snapshotId === id)
    return { id, status: 'PUBLISHED' };
  const row = await db
    .prepare(
      'SELECT state_json,result_json FROM initialization_previews WHERE id=? AND competition_id=?',
    )
    .bind(id, competitionId)
    .first<{ state_json: string; result_json: string }>();
  if (!row)
    throw new AuthError(404, 'NOT_FOUND', 'Initialization preview not found.');
  const state = JSON.parse(row.state_json) as InitialState,
    result = await readStoredJson<InitialResult>(
      db,
      'INITIALIZATION_PREVIEW',
      id,
      row.result_json,
    );
  const schedule = await latestSchedule(db, state.season),
    week = weekSchedule(schedule.data, result.request.week),
    now = Date.now();
  // D27: a market opened after the opening week's cutoff starts locked. It
  // must be the current week; members place D28 orders until it settles.
  const locked = result.cutoff <= now;
  if (locked && !isCurrentWeek(schedule.data, result.request.week, now))
    throw new AuthError(
      409,
      'INITIALIZATION_UNSAFE',
      'A market can open after a cutoff only at the current week.',
    );
  if (
    state.startsAt > now ||
    (!locked &&
      (result.expires <= now ||
        week.games.some((g) => g.status !== 'SCHEDULED')))
  )
    throw new AuthError(
      409,
      'INITIALIZATION_UNSAFE',
      'Opening requires a fresh schedule, the competition start time, and no games underway.',
    );
  const version = `initial:${id}`,
    period = `first:${id}`,
    guard = crypto.randomUUID();
  // The full body lives in stored parts; the row keeps the fields SQL reads.
  const body = partStatements(
    db,
    'INITIALIZATION',
    competitionId,
    JSON.stringify({
      snapshot: result.snapshot,
      history: result.history,
      noHistory: result.request.noHistory,
      sourceIds: result.request.historyImportIds,
    }),
  );
  const index = JSON.stringify({
    snapshot: {
      snapshotId: result.snapshot.snapshotId,
      eligiblePool: result.snapshot.eligiblePool,
      prices: result.snapshot.prices.map((p) => ({ playerId: p.playerId })),
      positionalMedians: result.snapshot.positionalMedians.map((m) => ({
        position: m.position,
        performanceRating: m.performanceRating,
      })),
    },
    stored: body.ref,
  });
  // Each bound price list stays well under D1's 2 MB value limit.
  const priceGroups: (typeof result.snapshot.prices)[] = [];
  for (let i = 0; i < result.snapshot.prices.length; i += 100)
    priceGroups.push(result.snapshot.prices.slice(i, i + 100));
  await db.batch([
    db
      .prepare(
        `INSERT INTO market_operation_guards(id,passed) VALUES(?,CASE WHEN (${initialStateSql})=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin')
      AND (?=1 OR (?>CAST(unixepoch('subsec')*1000 AS INTEGER) AND ?>CAST(unixepoch('subsec')*1000 AS INTEGER))) THEN 1 ELSE 0 END)`,
      )
      .bind(
        guard,
        competitionId,
        row.state_json,
        actor,
        locked ? 1 : 0,
        result.cutoff,
        result.expires,
      ),
    db
      .prepare(
        'INSERT INTO market_initializations(competition_id,settings_version,first_week,body_json) VALUES(?,?,?,?)',
      )
      .bind(competitionId, state.settingsVersion, result.request.week, index),
    ...body.statements,
    db
      .prepare(
        "INSERT INTO price_versions(id,competition_id,kind,settings_version) VALUES(?,?,'INITIAL',?)",
      )
      .bind(version, competitionId, state.settingsVersion),
    ...priceGroups.map((group) =>
      db
        .prepare(
          `INSERT INTO market_prices(competition_id,price_version_id,player_id,performance_rating,performance_target_dollars,starting_shares_outstanding,unrestricted_price_dollars,lower_limit_cents,upper_limit_cents,final_price_cents,explanation_json)
      SELECT ?,?,json_extract(p.value,'$.playerId'),json_extract(p.value,'$.performanceRating'),json_extract(p.value,'$.targetPrice'),0,json_extract(p.value,'$.boundedPrice'),?,?,json_extract(p.value,'$.finalPriceCents'),p.value FROM json_each(?) p`,
        )
        .bind(
          competitionId,
          version,
          Math.round(result.snapshot.pricing.minPrice * 100),
          Math.round(result.snapshot.pricing.maxPrice * 100),
          JSON.stringify(group),
        ),
    ),
    db
      .prepare(
        "UPDATE price_versions SET status='PUBLISHED',published_at=? WHERE id=?",
      )
      .bind(now, version),
    db
      .prepare(
        `INSERT INTO market_periods(id,competition_id,period_number,season,week,settings_version,opens_at,closes_at,opening_price_version_id,schedule_expires_at,not_before) VALUES(?,?,1,?,?,?,?,?,?,?,?)`,
      )
      .bind(
        period,
        competitionId,
        state.season,
        result.request.week,
        state.settingsVersion,
        // A locked opening's period opened just before its cutoff, so members
        // who join afterward are not ranked for that week (D07).
        locked ? result.cutoff - 1 : now,
        result.cutoff,
        version,
        result.expires,
        state.startsAt,
      ),
    db
      .prepare(
        'INSERT INTO period_opening_ownership(competition_id,market_period_id,player_id,quantity) SELECT competition_id,?,player_id,0 FROM competition_players WHERE competition_id=?',
      )
      .bind(period, competitionId),
    db
      .prepare(
        'UPDATE market_periods SET opening_snapshot_sealed_at=? WHERE id=?',
      )
      .bind(now, period),
    db
      .prepare(
        "UPDATE competitions SET status='ACTIVE',active_price_version_id=?,current_period_id=? WHERE id=?",
      )
      .bind(version, period, competitionId),
    db
      .prepare("UPDATE market_periods SET status='OPEN' WHERE id=?")
      .bind(period),
    db
      .prepare("UPDATE market_periods SET status='LOCKED' WHERE id=? AND ?=1")
      .bind(period, locked ? 1 : 0),
    db
      .prepare(
        "INSERT INTO audit_logs(id,competition_id,actor_user_id,action,reason,details_json) VALUES(?,?,?,'MARKET_INITIALIZED',?,?)",
      )
      .bind(
        `initialize:${id}`,
        competitionId,
        actor,
        reason,
        JSON.stringify({ previewId: id, priceVersionId: version }),
      ),
    db.prepare('DELETE FROM market_operation_guards WHERE id=?').bind(guard),
  ]);
  return { id, status: 'PUBLISHED' };
}
