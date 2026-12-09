import { z } from 'zod';

const identity = z.string().min(1).max(200);
export const tradeInputSchema = z.strictObject({
  playerId: identity,
  priceVersionId: identity,
  quantity: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export const tradeExecutionSchema = tradeInputSchema.extend({
  idempotencyKey: z.string().min(1).max(200),
  /** D32: the most a purchase may cost, or the least a sale may return. */
  limitAmountCents: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
});
export const tradePreviewSchema = tradeInputSchema.extend({
  side: z.enum(['BUY', 'SELL']),
});
export type TradeInput = z.infer<typeof tradeInputSchema>;
export type TradeSide = 'BUY' | 'SELL';
export type TradeExecution = z.infer<typeof tradeExecutionSchema> & {
  side: TradeSide;
};
export interface TradeScope {
  competitionId: string;
  userId: string;
}
export interface TradePreview {
  allowed: boolean;
  violations: { code: string; message: string }[];
  side: TradeSide;
  playerId: string;
  quantity: number;
  priceVersionId: string | null;
  /** The average per share, rounded half up; the posted price at fixed prices. */
  priceCents: number | null;
  /** True when the price moves with each trade (D32). */
  livePricing: boolean;
  /** The current price, and the price once this trade is done. */
  quoteCents: number | null;
  nextQuoteCents: number | null;
  amountCents: number | null;
  remainingCashCents: number | null;
  resultingQuantity: number | null;
  resultingBasisCents: number | null;
  basisDeltaCents: number | null;
  realizedGainCents: number | null;
  portfolioValueCents: number | null;
  positionValueCents: number | null;
}
