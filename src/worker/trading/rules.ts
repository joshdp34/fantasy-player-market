import type {
  TradeInput,
  TradeSide,
  TradePreview,
} from '../../shared/trading-contract';
import type { TradingState } from './repository';

const MAX = BigInt(Number.MAX_SAFE_INTEGER);
export interface Violation {
  code: string;
  message: string;
}

/** Exact positive half-up allocation. The final sale consumes the remaining basis. */
export function allocateBasis(basis: number, sold: number, owned: number) {
  if (
    ![basis, sold, owned].every(Number.isSafeInteger) ||
    basis < 0 ||
    sold < 1 ||
    sold > owned
  )
    throw new Error('Invalid cost-basis allocation');
  return Number(
    (2n * BigInt(basis) * BigInt(sold) + BigInt(owned)) / (2n * BigInt(owned)),
  );
}
// Compare cents with the stored decimal setting without floating-point products.
function ratio(value: number): [bigint, bigint] {
  const [mantissa, exponent = '0'] = value.toString().split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  const scale = fraction.length - Number(exponent);
  const numerator = BigInt(whole! + fraction);
  return scale >= 0
    ? [numerator, 10n ** BigInt(scale)]
    : [numerator * 10n ** BigInt(-scale), 1n];
}
export function evaluateTrade(
  state: TradingState,
  input: TradeInput & { side: TradeSide },
  now = Date.now(),
): TradePreview {
  const violations: Violation[] = [];
  const fail = (code: string, message: string) => {
    if (!violations.some((v) => v.code === code))
      violations.push({ code, message });
  };
  const safe = (value: bigint): number | null => {
    if (value < -MAX || value > MAX) {
      fail(
        'AMOUNT_OUT_OF_RANGE',
        'This trade exceeds the supported exact amount range.',
      );
      return null;
    }
    return Number(value);
  };
  const integer = (value: number | null): value is number =>
    value !== null && Number.isSafeInteger(value) && value >= 0;
  if (state.memberStatus !== 'ACTIVE')
    fail('MEMBERSHIP_REQUIRED', 'Active membership is required to trade.');
  if (
    state.scheduleExpiresAt !== null &&
    state.scheduleExpiresAt !== undefined &&
    now >= state.scheduleExpiresAt
  )
    fail(
      'STALE_SCHEDULE',
      'Schedule verification expired. Trading is paused until it is refreshed.',
    );
  if (
    state.competitionStatus !== 'ACTIVE' ||
    state.periodStatus !== 'OPEN' ||
    state.opensAt === null ||
    state.closesAt === null ||
    now < state.opensAt ||
    now >= state.closesAt ||
    now >= state.competitionEndsAt
  )
    fail('MARKET_CLOSED', 'Trading is closed for this period.');
  if (
    !state.periodId ||
    !state.priceVersionId ||
    state.priceStatus !== 'PUBLISHED' ||
    state.openingPriceVersionId !== state.priceVersionId
  )
    fail(
      'PRICES_UNAVAILABLE',
      'The market has no executable published prices.',
    );
  if (input.priceVersionId !== state.priceVersionId)
    fail('STALE_PRICE', 'Prices changed. Request a new preview.');
  if (
    !state.playerId ||
    state.tradeable !== 1 ||
    (input.side === 'BUY'
      ? state.buyEnabled !== 1 ||
        state.playerStatus?.toUpperCase() === 'RELEASED'
      : state.sellEnabled !== 1)
  )
    fail(
      'PLAYER_UNAVAILABLE',
      `This player is unavailable for ${input.side === 'BUY' ? 'purchases' : 'sales'}.`,
    );
  const settingsValid =
    integer(state.maxShares) &&
    state.maxShares > 0 &&
    state.maxConcentration !== null &&
    Number.isFinite(state.maxConcentration) &&
    state.maxConcentration > 0 &&
    state.maxConcentration <= 1 &&
    state.feeRate === 0;
  if (!settingsValid)
    fail(
      'SETTINGS_UNAVAILABLE',
      'Trading settings are unavailable or unsupported.',
    );
  if (!integer(state.cashCents))
    fail('ACCOUNT_UNAVAILABLE', 'The account balance is unavailable.');
  let portfolio: bigint | null = integer(state.cashCents)
    ? BigInt(state.cashCents)
    : null;
  for (const holding of state.holdings) {
    if (
      !integer(holding.priceCents) ||
      holding.priceCents === 0 ||
      !integer(holding.quantity) ||
      !integer(holding.basisCents)
    ) {
      portfolio = null;
      fail(
        'VALUATION_UNAVAILABLE',
        'A held player is missing a valid published price or holding record.',
      );
    } else if (portfolio !== null)
      portfolio += BigInt(holding.quantity) * BigInt(holding.priceCents);
  }
  const owned = state.holdings.find((h) => h.playerId === input.playerId);
  const quantity = owned?.quantity ?? 0;
  const basis = owned?.basisCents ?? 0;
  const resultingQuantity = safe(
    BigInt(quantity) +
      (input.side === 'BUY' ? 1n : -1n) * BigInt(input.quantity),
  );
  let amountCents: number | null = null,
    remainingCashCents: number | null = null,
    resultingBasisCents: number | null = null,
    basisDeltaCents: number | null = null,
    realizedGainCents: number | null = null,
    positionValueCents: number | null = null;
  const portfolioValueCents = portfolio === null ? null : safe(portfolio);
  if (!integer(state.priceCents) || state.priceCents === 0)
    fail('PRICES_UNAVAILABLE', 'This player has no valid published price.');
  else {
    const amount = BigInt(input.quantity) * BigInt(state.priceCents);
    amountCents = safe(amount);
    if (integer(state.cashCents))
      remainingCashCents = safe(
        BigInt(state.cashCents) + (input.side === 'BUY' ? -amount : amount),
      );
    if (resultingQuantity !== null)
      positionValueCents = safe(
        BigInt(resultingQuantity) * BigInt(state.priceCents),
      );
    if (input.side === 'BUY') {
      if (amount > BigInt(state.cashCents))
        fail('INSUFFICIENT_CASH', 'The purchase exceeds available cash.');
      if (
        resultingQuantity !== null &&
        state.maxShares !== null &&
        resultingQuantity > state.maxShares
      )
        fail('SHARE_LIMIT', 'The resulting position exceeds the share limit.');
      if (settingsValid && portfolio !== null && resultingQuantity !== null) {
        const [numerator, denominator] = ratio(state.maxConcentration!);
        if (
          BigInt(resultingQuantity) * BigInt(state.priceCents) * denominator >
          portfolio * numerator
        )
          fail(
            'CONCENTRATION_LIMIT',
            'The resulting position exceeds the concentration limit.',
          );
      }
      resultingBasisCents = safe(BigInt(basis) + amount);
      basisDeltaCents = amountCents;
    } else if (input.quantity > quantity)
      fail('INSUFFICIENT_SHARES', 'The sale exceeds the shares you own.');
    else {
      const allocation = allocateBasis(basis, input.quantity, quantity);
      basisDeltaCents = -allocation;
      resultingBasisCents = basis - allocation;
      realizedGainCents = safe(amount - BigInt(allocation));
    }
  }
  return {
    allowed: violations.length === 0,
    violations,
    side: input.side,
    playerId: input.playerId,
    quantity: input.quantity,
    priceVersionId: state.priceVersionId,
    priceCents: state.priceCents,
    amountCents,
    remainingCashCents,
    resultingQuantity,
    resultingBasisCents,
    basisDeltaCents,
    realizedGainCents,
    portfolioValueCents,
    positionValueCents,
  };
}
