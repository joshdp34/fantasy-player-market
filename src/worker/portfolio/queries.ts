import { AuthError } from '../auth/security';
import {
  valuePortfolio,
  rankPortfolios,
  type PortfolioInput,
  type RankingInput,
  type RankingWindow,
} from '../../shared/portfolio';

export const readableMember = "m.status IN ('ACTIVE','SUSPENDED')";
export async function readPortfolio(
  db: D1Database,
  competitionId: string,
  userId: string,
) {
  const row = await db
    .prepare(
      `SELECT json_object('member',json_object('id',m.id,'competition_id',m.competition_id,'user_id',m.user_id,'status',m.status,'starting_cash_cents',m.starting_cash_cents,'cash_balance_cents',m.cash_balance_cents),
    'asOf',CAST(unixepoch('subsec')*1000 AS INTEGER),'priceVersionId',v.id,'cashCents',m.cash_balance_cents,'startingCashCents',m.starting_cash_cents,
    'holdings',json((SELECT json_group_array(json_object('playerId',h.player_id,'name',a.display_name,'position',a.position,'quantity',h.quantity,'basisCents',h.total_cost_basis_cents,'priceCents',p.final_price_cents)) FROM holdings h JOIN players a ON a.id=h.player_id LEFT JOIN market_prices p ON p.competition_id=h.competition_id AND p.player_id=h.player_id AND p.price_version_id=v.id WHERE h.competition_id=c.id AND h.user_id=m.user_id)),
    'realized',json((SELECT json_group_array(json_object('playerId',r.player_id,'gainCents',r.gain)) FROM (SELECT player_id,SUM(total_amount_cents+cost_basis_delta_cents) gain FROM trades WHERE competition_id=c.id AND user_id=m.user_id AND trade_type='SELL' GROUP BY player_id ORDER BY player_id) r)),
    'errors',(SELECT COUNT(*) FROM cash_reconciliation WHERE competition_id=c.id AND user_id=m.user_id AND difference_cents<>0)+(SELECT COUNT(*) FROM holdings_reconciliation WHERE competition_id=c.id AND user_id=m.user_id AND (quantity_difference<>0 OR cost_basis_difference_cents<>0))) body
    FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=? AND ${readableMember}
    LEFT JOIN price_versions v ON v.competition_id=c.id AND v.id=c.active_price_version_id AND v.status='PUBLISHED' WHERE c.id=?`,
    )
    .bind(userId, competitionId)
    .first<{ body: string }>();
  if (!row) throw new AuthError(404, 'NOT_FOUND', 'Portfolio not found.');
  const input = JSON.parse(row.body) as PortfolioInput & {
    member: {
      id: string;
      competition_id: string;
      user_id: string;
      status: string;
      starting_cash_cents: number;
      cash_balance_cents: number;
    };
    asOf: number;
    priceVersionId: string | null;
    errors: number;
  };
  if (input.errors)
    throw new AuthError(
      409,
      'PORTFOLIO_INCONSISTENT',
      'Portfolio records require reconciliation.',
    );
  try {
    return {
      competitionId,
      member: input.member,
      asOf: input.asOf,
      priceVersionId: input.priceVersionId,
      ...valuePortfolio(input),
    };
  } catch {
    throw new AuthError(
      409,
      'VALUATION_UNAVAILABLE',
      'A complete, reconciled portfolio valuation is unavailable.',
    );
  }
}

export async function readRankings(
  db: D1Database,
  competitionId: string,
  userId: string,
  window: RankingWindow,
  version?: string,
) {
  const row = await db
    .prepare(
      `SELECT json_object('priceVersionId',v.id,'targetPeriod',target.period_number,
    'members',json((SELECT json_group_array(json_object('userId',member.user_id,'username',u.username,'joinedAt',member.joined_at,'startingCashCents',member.starting_cash_cents)) FROM competition_members member JOIN users u ON u.id=member.user_id WHERE member.competition_id=c.id)),
    'periods',json((SELECT json_group_array(json_object('number',p.period_number,'opensAt',p.opens_at,'priceVersionId',pv.id,'season',p.season,'week',p.week)) FROM market_periods p LEFT JOIN price_versions pv ON pv.competition_id=p.competition_id AND pv.market_period_id=p.id AND pv.status='PUBLISHED' AND p.status='COMPLETED' WHERE p.competition_id=c.id AND p.period_number<=target.period_number)),
    'snapshots',json((SELECT json_group_array(json_object('userId',s.user_id,'period',p.period_number,'totalCents',s.total_portfolio_value_cents)) FROM portfolio_snapshots s JOIN price_versions pv ON pv.id=s.price_version_id AND pv.competition_id=s.competition_id AND pv.status='PUBLISHED' JOIN market_periods p ON p.id=pv.market_period_id AND p.competition_id=pv.competition_id AND p.status='COMPLETED' WHERE s.competition_id=c.id AND p.period_number<=target.period_number))) body
    FROM competitions c JOIN competition_members m ON m.competition_id=c.id AND m.user_id=? AND ${readableMember}
    JOIN price_versions v ON v.competition_id=c.id AND v.id=COALESCE(?,c.active_price_version_id) AND v.status='PUBLISHED'
    LEFT JOIN market_periods target ON target.competition_id=c.id AND target.id=v.market_period_id AND target.status='COMPLETED' WHERE c.id=?`,
    )
    .bind(userId, version ?? null, competitionId)
    .first<{ body: string }>();
  if (!row)
    throw new AuthError(404, 'NOT_FOUND', 'Published standings not found.');
  const input = JSON.parse(row.body) as RankingInput;
  // Before the first settlement there is no snapshot to rank. The overall
  // ranking then uses each member's cash and holdings at the published
  // opening prices, the same single version as the portfolio read.
  // Historical standings never derive from live holdings, so this applies
  // only to the active version when nothing has settled yet.
  const active = await db
    .prepare(
      `SELECT c.active_price_version_id AS id,EXISTS(SELECT 1 FROM price_versions v WHERE v.competition_id=c.id AND v.kind='SETTLEMENT' AND v.status='PUBLISHED') AS settled
      FROM competitions c WHERE c.id=?`,
    )
    .bind(competitionId)
    .first<{ id: string | null; settled: number }>();
  if (
    input.targetPeriod === null &&
    window === 'season' &&
    active?.id === input.priceVersionId &&
    !active.settled
  ) {
    // CROSS JOIN keeps each member's holdings as the outer loop. Otherwise
    // SQLite scans every price once per member.
    const current = await db
      .prepare(
        `SELECT m.user_id AS userId,m.cash_balance_cents+COALESCE((SELECT SUM(h.quantity*mp.final_price_cents) FROM holdings h
          CROSS JOIN market_prices mp ON mp.competition_id=h.competition_id AND mp.player_id=h.player_id AND mp.price_version_id=?
          WHERE h.competition_id=m.competition_id AND h.user_id=m.user_id AND h.quantity>0),0) AS totalCents
        FROM competition_members m WHERE m.competition_id=?`,
      )
      .bind(input.priceVersionId, competitionId)
      .all<{ userId: string; totalCents: number }>();
    input.snapshots = current.results.map((r) => ({
      userId: r.userId,
      period: null,
      totalCents: r.totalCents,
    }));
  }
  return rankPortfolios(input, window);
}
