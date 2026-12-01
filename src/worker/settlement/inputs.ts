import type { GameHistoryEntry } from '../../shared/engine/history';
import type { initializeMarket } from '../../shared/engine/initialization';
import type { PricingConfig } from '../../shared/engine/pricing';
import type { ScoringConfig } from '../../shared/engine/scoring';
import type { Schedule } from './schedule';
import { AuthError } from '../auth/security';
import { byteLength, D1_VALUE_BYTES, readStoredJson } from '../db/parts';

export interface MarketState {
  competitionId: string;
  /** The current period's season. A continuous competition spans several. */
  season: number;
  /** Season of period 1; settlement history starts at its first week. */
  initialSeason: number;
  continuous: 0 | 1;
  endsAt: number;
  settingsVersion: number;
  periodId: string;
  periodNumber: number;
  week: number;
  closesAt: number;
  priceVersionId: string;
  priceStatus: string;
  firstWeek: number;
  settings: {
    pricing: PricingConfig;
    scoring: ScoringConfig;
    formulaVersion: string;
  };
  initial: {
    snapshot: Pick<
      ReturnType<typeof initializeMarket>,
      'snapshotId' | 'eligiblePool'
    > & {
      prices: { playerId: string }[];
      positionalMedians: { position: string; performanceRating: number }[];
    };
    history: GameHistoryEntry[];
  };
  schedule: { id: string; data: Schedule } | null;
  imports: { id: string; season: number; week: number }[];
  /** Frozen pool for this period. Position is the effective competition
   * position (D21), never the import-updated players projection. */
  pool: {
    playerId: string;
    position: string;
    buyEligible: number;
    released: number;
    /** 1 for a requested addition that this settlement will price. */
    addition: number;
    /** Entry period of an earlier addition; history starts after it. */
    entrySeason: number | null;
    entryWeek: number | null;
  }[];
  prices: { playerId: string; cents: number }[];
  ownership: { playerId: string; quantity: number }[];
  demand: { playerId: string; bought: number; sold: number }[];
  members: {
    userId: string;
    status: string;
    cash: number;
    startingCash: number;
    joinedAt: number;
  }[];
  holdings: {
    userId: string;
    playerId: string;
    quantity: number;
    basis: number;
  }[];
  cashErrors: number;
  holdingErrors: number;
}

// Mutable settlement inputs are captured by one SQL statement and compared again
// in every publication batch. Import bodies and initialization history are
// immutable, so the history is read from stored parts (migration 0017) and
// attached by parseMarketState instead of being compared. `elig` builds one
// position map from the frozen pool; scanning that list again for every player
// would read hundreds of thousands of rows.
export const marketStateSql = `SELECT json_patch(json_object(
 'competitionId',c.id,'season',p.season,'continuous',c.continuous,'endsAt',c.ends_at,'settingsVersion',p.settings_version,
 'initialSeason',(SELECT first.season FROM market_periods first WHERE first.competition_id=c.id AND first.period_number=1),
 'periodId',p.id,'periodNumber',p.period_number,'week',p.week,'closesAt',p.closes_at,
 'priceVersionId',c.active_price_version_id,'priceStatus',v.status,'firstWeek',init.first_week,
 'settings',json_object('formulaVersion',s.formula_version,'scoring',json(s.fantasy_scoring_json),
   'pricing',json_object('weights',json_array(s.performance_weight_1,s.performance_weight_2,s.performance_weight_3),
   'basePrice',s.base_price_cents/100.0,'performanceMultiplier',s.performance_multiplier,'alpha',s.smoothing_alpha,
   'lambda',s.demand_lambda,'liquidityFloor',s.liquidity_parameter,'maxWeeklyChange',s.maximum_weekly_change,
   'minPrice',s.minimum_price_cents/100.0,'maxPrice',s.maximum_price_cents/100.0)),
 'initial',json_object('snapshot',json_object(
   'snapshotId',json_extract(init.body_json,'$.snapshot.snapshotId'),'eligiblePool',json_extract(init.body_json,'$.snapshot.eligiblePool'),
   'prices',json((SELECT json_group_array(json_object('playerId',json_extract(ip.value,'$.playerId'))) FROM json_each(init.body_json,'$.snapshot.prices') ip)),
   'positionalMedians',json((SELECT json_group_array(json_object('position',json_extract(pm.value,'$.position'),'performanceRating',json_extract(pm.value,'$.performanceRating'))) FROM json_each(init.body_json,'$.snapshot.positionalMedians') pm)))),
 'schedule',json((SELECT json_object('id',ss.id,'data',json(ss.body_json)) FROM schedule_snapshots ss WHERE ss.season=p.season ORDER BY ss.retrieved_at DESC,ss.id DESC LIMIT 1)),
 'imports',json((SELECT json_group_array(json_object('id',i.id,'season',json_extract(i.manifest_json,'$.season'),'week',json_extract(i.manifest_json,'$.week'))) FROM (
   SELECT di.id,di.manifest_json FROM data_imports di WHERE di.status='COMPLETE' AND di.schema_version='fpm-nflverse-v1'
   AND json_extract(di.manifest_json,'$.week') BETWEEN 1 AND 18
   AND json_extract(di.manifest_json,'$.season')*100+json_extract(di.manifest_json,'$.week')
     BETWEEN (SELECT first.season FROM market_periods first WHERE first.competition_id=c.id AND first.period_number=1)*100+init.first_week AND p.season*100+p.week
   AND di.id=(SELECT newer.id FROM data_imports newer WHERE newer.status='COMPLETE' AND newer.schema_version='fpm-nflverse-v1'
     AND json_extract(newer.manifest_json,'$.season')=json_extract(di.manifest_json,'$.season') AND json_extract(newer.manifest_json,'$.week')=json_extract(di.manifest_json,'$.week')
     ORDER BY newer.retrieved_at DESC,newer.id DESC LIMIT 1) ORDER BY json_extract(di.manifest_json,'$.season'),json_extract(di.manifest_json,'$.week')) i))
 ),json_object('pool',json((SELECT json_group_array(json_object('playerId',pool.player_id,'position',pool.position,'buyEligible',pool.buy_eligible,
   'released',pool.released,'addition',pool.addition,'entrySeason',pool.entry_season,'entryWeek',pool.entry_week)) FROM (
   SELECT cp.player_id,COALESCE(
     (SELECT pos.position FROM competition_player_positions pos WHERE pos.competition_id=cp.competition_id AND pos.player_id=cp.player_id
       AND pos.season*100+pos.week<=p.season*100+p.week ORDER BY pos.season DESC,pos.week DESC LIMIT 1),
     pa.position,
     json_extract(elig.positions,'$."'||cp.player_id||'"')) AS position,
     cp.buy_enabled*cp.is_tradeable AS buy_eligible,CASE WHEN a.status='RELEASED' THEN 1 ELSE 0 END AS released,
     CASE WHEN pa.player_id IS NOT NULL AND pa.entry_period_id IS NULL THEN 1 ELSE 0 END AS addition,pa.entry_season,pa.entry_week
   FROM (SELECT json_group_object(json_extract(e.value,'$.playerId'),json_extract(e.value,'$.position')) AS positions
     FROM json_each(init.body_json,'$.snapshot.eligiblePool') e) elig
   CROSS JOIN competition_players cp JOIN players a ON a.id=cp.player_id
   LEFT JOIN player_additions pa ON pa.competition_id=cp.competition_id AND pa.player_id=cp.player_id
   WHERE cp.competition_id=c.id ORDER BY cp.player_id) pool)),
 'prices',json((SELECT json_group_array(json_object('playerId',mp.player_id,'cents',mp.final_price_cents)) FROM (
   SELECT player_id,final_price_cents FROM market_prices WHERE competition_id=c.id AND price_version_id=c.active_price_version_id ORDER BY player_id) mp)),
 'ownership',json((SELECT json_group_array(json_object('playerId',o.player_id,'quantity',o.quantity)) FROM (
   SELECT player_id,quantity FROM period_opening_ownership WHERE competition_id=c.id AND market_period_id=p.id ORDER BY player_id) o)),
 'demand',json((SELECT json_group_array(json_object('playerId',d.player_id,'bought',d.bought,'sold',d.sold)) FROM (
   SELECT player_id,SUM(CASE trade_type WHEN 'BUY' THEN quantity ELSE 0 END) bought,SUM(CASE trade_type WHEN 'SELL' THEN quantity ELSE 0 END) sold
   FROM trades WHERE competition_id=c.id AND market_period_id=p.id GROUP BY player_id ORDER BY player_id) d)),
 'members',json((SELECT json_group_array(json_object('userId',m.user_id,'status',m.status,'cash',m.cash_balance_cents,'startingCash',m.starting_cash_cents,'joinedAt',m.joined_at)) FROM (
   SELECT * FROM competition_members WHERE competition_id=c.id ORDER BY user_id) m)),
 'holdings',json((SELECT json_group_array(json_object('userId',h.user_id,'playerId',h.player_id,'quantity',h.quantity,'basis',h.total_cost_basis_cents)) FROM (
   SELECT * FROM holdings WHERE competition_id=c.id AND quantity>0 ORDER BY user_id,player_id) h)),
 'cashErrors',(SELECT COUNT(*) FROM cash_reconciliation WHERE competition_id=c.id AND difference_cents<>0),
 'holdingErrors',(SELECT COUNT(*) FROM holdings_reconciliation WHERE competition_id=c.id AND (quantity_difference<>0 OR cost_basis_difference_cents<>0))
)) AS body
FROM competitions c JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
JOIN competition_settings s ON s.competition_id=c.id AND s.version=p.settings_version
JOIN market_initializations init ON init.competition_id=c.id
JOIN price_versions v ON v.competition_id=c.id AND v.id=c.active_price_version_id
WHERE c.id=? AND p.id=? AND p.opening_price_version_id=c.active_price_version_id`;

export async function readMarketState(
  db: D1Database,
  competitionId: string,
  periodId: string,
) {
  const row = await db
    .prepare(marketStateSql)
    .bind(competitionId, periodId)
    .first<{ body: string }>();
  if (!row)
    throw new AuthError(
      409,
      'MARKET_NOT_INITIALIZED',
      'The current period requires frozen initialization and published opening prices.',
    );
  // The guard binds this value, and D1 caps a bound value at 2 MB.
  if (byteLength(row.body) > D1_VALUE_BYTES - 100_000)
    throw new AuthError(
      409,
      'MARKET_STATE_TOO_LARGE',
      'Settlement inputs exceed the hosted database value limit.',
    );
  return {
    serialized: row.body,
    state: await parseMarketState(db, competitionId, row.body),
  };
}
/** Parses compared settlement inputs and attaches the frozen initial history. */
export async function parseMarketState(
  db: D1Database,
  competitionId: string,
  serialized: string,
) {
  const state = JSON.parse(serialized) as MarketState;
  const init = await db
    .prepare(
      'SELECT body_json FROM market_initializations WHERE competition_id=?',
    )
    .bind(competitionId)
    .first<{ body_json: string }>();
  if (!init)
    throw new AuthError(
      409,
      'MARKET_NOT_INITIALIZED',
      'The competition has no frozen initialization.',
    );
  const body = await readStoredJson<{ history: GameHistoryEntry[] }>(
    db,
    'INITIALIZATION',
    competitionId,
    init.body_json,
  );
  state.initial.history = body.history;
  return state;
}
export function currentInputGuard(
  db: D1Database,
  competitionId: string,
  periodId: string,
  serialized: string,
  actorId?: string,
) {
  const id = crypto.randomUUID();
  return {
    id,
    statement: db
      .prepare(
        `INSERT INTO market_operation_guards(id,passed) VALUES(?,CASE WHEN (${marketStateSql})=?
    ${actorId ? "AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin')" : ''} THEN 1 ELSE 0 END)`,
      )
      .bind(
        id,
        competitionId,
        periodId,
        serialized,
        ...(actorId ? [actorId] : []),
      ),
    cleanup: db
      .prepare('DELETE FROM market_operation_guards WHERE id=?')
      .bind(id),
  };
}
