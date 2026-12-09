import { AuthError, hash, type AuthSession } from '../auth/security';
import type {
  TradeExecution,
  TradeInput,
  TradeSide,
} from '../../shared/trading-contract';
import {
  readTradeReceipt,
  readTradingState,
  tradeStatements,
} from './repository';
import { evaluateTrade } from './rules';

export async function previewTrade(
  db: D1Database,
  competitionId: string,
  session: AuthSession,
  input: TradeInput & { side: TradeSide },
) {
  const snapshot = await readTradingState(
    db,
    { competitionId, userId: session.user.id },
    input.playerId,
  );
  if (!snapshot)
    throw new AuthError(404, 'NOT_FOUND', 'Competition membership not found.');
  if (snapshot.state.memberStatus !== 'ACTIVE')
    throw new AuthError(
      403,
      'MEMBERSHIP_REQUIRED',
      'Active membership is required to trade.',
    );
  return evaluateTrade(snapshot.state, input);
}

export async function executeTrade(
  db: D1Database,
  competitionId: string,
  session: AuthSession,
  input: TradeExecution,
) {
  const scope = { competitionId, userId: session.user.id };
  // Requests without a limit keep the original fingerprint, so a retry of a
  // trade sent before D32 still matches its receipt.
  const fingerprint = await hash(
    JSON.stringify([
      input.side,
      input.playerId,
      input.priceVersionId,
      input.quantity,
      ...(input.limitAmountCents === undefined ? [] : [input.limitAmountCents]),
    ]),
  );
  const receipt = async () => {
    const existing = await readTradeReceipt(db, scope, input.idempotencyKey);
    if (!existing) return null;
    if (existing.request_fingerprint !== fingerprint)
      throw new AuthError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'This request key was already used for a different trade.',
      );
    return JSON.parse(existing.response_json) as Record<string, unknown>;
  };
  // A receipt is a read: it survives a closed period or a later suspension.
  // New mutations still require active membership and an unrevoked session in D1.
  for (let attempt = 0; attempt < 4; attempt++) {
    const existing = await receipt();
    if (existing) return existing;
    const snapshot = await readTradingState(db, scope, input.playerId);
    if (!snapshot)
      throw new AuthError(
        404,
        'NOT_FOUND',
        'Competition membership not found.',
      );
    const result = evaluateTrade(snapshot.state, input);
    if (!result.allowed) {
      // Another request might have committed this key between our reads.
      const concurrent = await receipt();
      if (concurrent) return concurrent;
      const violation = result.violations[0]!;
      throw new AuthError(
        violation.code === 'MEMBERSHIP_REQUIRED' ? 403 : 409,
        violation.code,
        violation.message,
      );
    }
    const id = crypto.randomUUID();
    const response = { ...result, tradeId: id, competitionId };
    try {
      await db.batch(
        tradeStatements(
          db,
          scope,
          input,
          session.tokenHash,
          snapshot.serialized,
          fingerprint,
          {
            id,
            periodId: snapshot.state.periodId!,
            priceCents: result.priceCents!,
            amountCents: result.amountCents!,
            basisDeltaCents: result.basisDeltaCents!,
            resultingQuantity: result.resultingQuantity!,
            resultingBasisCents: result.resultingBasisCents!,
            response,
          },
        ),
      );
    } catch (error) {
      const concurrent = await receipt();
      if (concurrent) return concurrent;
      if (
        error instanceof Error &&
        error.message.includes('trade_snapshot_current')
      )
        continue;
      throw error;
    }
    const committed = await receipt();
    if (committed) return committed;
    throw new Error('Committed trade receipt is unavailable');
  }
  throw new AuthError(
    409,
    'TRADE_STATE_CHANGED',
    'The account or market changed. Refresh and retry with the same request key.',
  );
}
