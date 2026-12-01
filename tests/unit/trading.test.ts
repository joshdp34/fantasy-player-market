import { describe, expect, it } from 'vitest';
import { allocateBasis, evaluateTrade } from '../../src/worker/trading/rules';
import type { TradingState } from '../../src/worker/trading/repository';

function market(overrides: Partial<TradingState> = {}): TradingState {
  return {
    competitionStatus: 'ACTIVE',
    competitionEndsAt: 10000,
    memberStatus: 'ACTIVE',
    cashCents: 1000000,
    periodId: 'p',
    periodStatus: 'OPEN',
    opensAt: 100,
    closesAt: 1000,
    priceVersionId: 'v',
    openingPriceVersionId: 'v',
    priceStatus: 'PUBLISHED',
    settingsVersion: 1,
    maxShares: 50,
    maxConcentration: 0.2,
    feeRate: 0,
    playerId: 'qb',
    tradeable: 1,
    buyEnabled: 1,
    sellEnabled: 1,
    playerStatus: 'ACTIVE',
    priceCents: 10000,
    holdings: [],
    ...overrides,
  };
}
const buy = {
  side: 'BUY' as const,
  playerId: 'qb',
  priceVersionId: 'v',
  quantity: 20,
};
const codes = (state: TradingState, input = buy, now = 500) =>
  evaluateTrade(state, input, now).violations.map((v) => v.code);

describe('approved trade calculations', () => {
  it('accepts exactly 20% including cash and rejects one cent beyond it', () => {
    expect(evaluateTrade(market(), buy, 500)).toMatchObject({
      allowed: true,
      amountCents: 200000,
      remainingCashCents: 800000,
      portfolioValueCents: 1000000,
    });
    expect(codes(market({ cashCents: 999999 }))).toContain(
      'CONCENTRATION_LIMIT',
    );
  });
  it('limits the full position, not just the new purchase', () => {
    const state = market({
      cashCents: 810000,
      holdings: [
        { playerId: 'qb', quantity: 19, basisCents: 190000, priceCents: 10000 },
      ],
    });
    expect(codes(state, { ...buy, quantity: 1 })).toEqual([]);
    expect(codes(state, { ...buy, quantity: 2 })).toContain(
      'CONCENTRATION_LIMIT',
    );
  });
  it('permits sales from an appreciated position above the purchase limits', () => {
    const state = market({
      cashCents: 1000,
      holdings: [
        { playerId: 'qb', quantity: 60, basisCents: 300000, priceCents: 10000 },
      ],
    });
    expect(
      evaluateTrade(state, { ...buy, side: 'SELL', quantity: 1 }, 500),
    ).toMatchObject({
      allowed: true,
      remainingCashCents: 11000,
      resultingQuantity: 59,
      realizedGainCents: 5000,
    });
    expect(codes(state, { ...buy, quantity: 1 })).toContain(
      'CONCENTRATION_LIMIT',
    );
  });
  it('accepts 50 shares and rejects 51 independently of concentration', () => {
    expect(
      codes(market({ priceCents: 500 }), { ...buy, quantity: 50 }),
    ).toEqual([]);
    expect(
      codes(market({ priceCents: 500 }), { ...buy, quantity: 51 }),
    ).toEqual(['SHARE_LIMIT']);
  });
  it('allocates approved cent examples and leaves no basis after a full liquidation', () => {
    expect(allocateBasis(1001, 1, 3)).toBe(334);
    expect(allocateBasis(667, 1, 2)).toBe(334);
    expect(allocateBasis(333, 1, 1)).toBe(333);
    expect(allocateBasis(1, 1, 2)).toBe(1);
    expect(allocateBasis(Number.MAX_SAFE_INTEGER, 2, 3)).toBe(6004799503160661);
    for (let basis = 0; basis <= 300; basis++) {
      let remaining = basis;
      for (let owned = 13; owned >= 1; owned--)
        remaining -= allocateBasis(remaining, 1, owned);
      expect(remaining).toBe(0);
    }
  });
  it('rejects unsafe amounts before conversion back to numbers', () => {
    expect(
      codes(market(), { ...buy, quantity: Number.MAX_SAFE_INTEGER }),
    ).toContain('AMOUNT_OUT_OF_RANGE');
    expect(
      codes(
        market({
          holdings: [
            {
              playerId: 'rb',
              quantity: Number.MAX_SAFE_INTEGER,
              basisCents: 1,
              priceCents: 20000,
            },
          ],
        }),
      ),
    ).toContain('AMOUNT_OUT_OF_RANGE');
  });
  it('rejects a missing held-player price instead of treating it as zero', () => {
    expect(
      codes(
        market({
          holdings: [
            {
              playerId: 'rb',
              quantity: 1,
              basisCents: 10000,
              priceCents: null,
            },
          ],
        }),
      ),
    ).toContain('VALUATION_UNAVAILABLE');
  });
  it('closes at the exact deadline and refuses trading before opening', () => {
    expect(codes(market(), buy, 999)).toEqual([]);
    expect(codes(market(), buy, 1000)).toContain('MARKET_CLOSED');
    expect(codes(market(), buy, 99)).toContain('MARKET_CLOSED');
  });
  it('distinguishes release restrictions from explicit buy/sell stops', () => {
    const state = market({
      playerStatus: 'RELEASED',
      holdings: [
        { playerId: 'qb', quantity: 2, basisCents: 20000, priceCents: 10000 },
      ],
    });
    expect(codes(state)).toContain('PLAYER_UNAVAILABLE');
    expect(
      evaluateTrade(state, { ...buy, side: 'SELL', quantity: 1 }, 500).allowed,
    ).toBe(true);
    expect(
      evaluateTrade(
        { ...state, sellEnabled: 0 },
        { ...buy, side: 'SELL', quantity: 1 },
        500,
      ).allowed,
    ).toBe(false);
  });
});
