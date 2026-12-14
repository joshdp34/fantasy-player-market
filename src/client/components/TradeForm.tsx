import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  api,
  ApiError,
  base,
  money,
  type Player,
  type Session,
  type TradePreview,
} from '../api/participant';

interface Intent {
  side: 'BUY' | 'SELL';
  playerId: string;
  priceVersionId: string;
  quantity: number;
  idempotencyKey: string;
  /** D32: the previewed cost or proceeds, so the trade cannot fill worse. */
  limitAmountCents?: number;
}
function restore(
  key: string,
  playerId: string,
): { intent: Intent | null; error: string } {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return { intent: null, error: '' };
    const value = JSON.parse(raw) as Intent;
    if (
      !['BUY', 'SELL'].includes(value.side) ||
      value.playerId !== playerId ||
      typeof value.priceVersionId !== 'string' ||
      !Number.isSafeInteger(value.quantity) ||
      value.quantity < 1 ||
      typeof value.idempotencyKey !== 'string' ||
      !value.idempotencyKey ||
      (value.limitAmountCents !== undefined &&
        (!Number.isSafeInteger(value.limitAmountCents) ||
          value.limitAmountCents < 1))
    )
      throw new Error();
    return { intent: value, error: '' };
  } catch {
    return {
      intent: null,
      error:
        'Trade recovery storage is unavailable. Restore browser storage access before placing a trade.',
    };
  }
}
const resolvedCodes = new Set([
  'STALE_PRICE',
  'PRICE_CHANGED',
  'MARKET_CLOSED',
  'PLAYER_LOCKED',
  'PLAYER_UNAVAILABLE',
  'INSUFFICIENT_CASH',
  'INSUFFICIENT_SHARES',
  'SHARE_LIMIT',
  'CONCENTRATION_LIMIT',
  'STALE_SCHEDULE',
  'PRICES_UNAVAILABLE',
  'VALUATION_UNAVAILABLE',
  'SETTINGS_UNAVAILABLE',
  'ACCOUNT_UNAVAILABLE',
  'AMOUNT_OUT_OF_RANGE',
  'MEMBERSHIP_REQUIRED',
]);

export function TradeForm({
  competitionId,
  session,
  player,
  version,
  blocked,
  live = false,
  gameStart = 'kickoff',
  onRefresh,
}: {
  competitionId: string;
  session: Session;
  player: Player;
  version: string;
  blocked: string;
  /** D32: the price moves with each trade until the player locks (D35). */
  live?: boolean;
  /** The sport's word for a game's start: kickoff or tip-off. */
  gameStart?: string;
  onRefresh: () => Promise<void>;
}) {
  const key = `fpm-trade:${JSON.stringify([session.user!.id, competitionId, player.playerId])}`;
  const [recovery] = useState(() => restore(key, player.playerId));
  const [pending, setPending] = useState<Intent | null>(recovery.intent);
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY'),
    [quantity, setQuantity] = useState('1');
  const [preview, setPreview] = useState<TradePreview | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const lock = useRef(false);
  const unavailable =
    blocked ||
    (side === 'BUY' &&
    (!player.buyEnabled || player.playerStatus.toUpperCase() === 'RELEASED')
      ? 'Purchases are unavailable for this player.'
      : side === 'SELL' && !player.sellEnabled
        ? 'Sales are unavailable for this player.'
        : '');
  async function requestPreview() {
    if (lock.current || pending || unavailable || recovery.error) return;
    const count = Number(quantity);
    if (!Number.isSafeInteger(count) || count < 1) {
      setMessage('Enter a positive whole-share quantity.');
      return;
    }
    lock.current = true;
    setBusy(true);
    setPreview(null);
    setMessage('');
    try {
      setPreview(
        await api<TradePreview>(
          `${base(competitionId)}/trades/preview`,
          undefined,
          {
            playerId: player.playerId,
            priceVersionId: version,
            side,
            quantity: count,
          },
          session.csrfToken,
        ),
      );
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : 'Preview unavailable. Try again.',
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function execute() {
    if (lock.current || recovery.error) return;
    if (
      !pending &&
      (!preview?.allowed || preview.priceVersionId !== version || unavailable)
    )
      return;
    const intent = pending ?? {
      side: preview!.side,
      playerId: player.playerId,
      priceVersionId: version,
      quantity: preview!.quantity,
      idempotencyKey: crypto.randomUUID(),
      ...(preview!.livePricing && preview!.amountCents !== null
        ? { limitAmountCents: preview!.amountCents }
        : {}),
    };
    lock.current = true;
    setBusy(true);
    setMessage('');
    try {
      // Save before sending. A retry after a lost response must use this exact request.
      sessionStorage.setItem(key, JSON.stringify(intent));
    } catch {
      setMessage(
        'The trade was not sent. Browser storage is required to recover a lost response.',
      );
      lock.current = false;
      setBusy(false);
      return;
    }
    setPending(intent);
    let committed = false;
    try {
      const { side: intentSide, ...body } = intent;
      const receipt = await api<TradePreview & { tradeId: string }>(
        `${base(competitionId)}/trades/${intentSide.toLowerCase()}`,
        undefined,
        body,
        session.csrfToken,
      );
      committed = true;
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* Replaying a retained receipt remains safe. */
      }
      setPending(null);
      setPreview(null);
      setMessage(
        `Trade confirmed: ${receipt.quantity} shares ${receipt.side === 'BUY' ? 'bought' : 'sold'} for ${money(receipt.amountCents)} in virtual money.`,
      );
    } catch (e) {
      if (e instanceof ApiError && resolvedCodes.has(e.code)) {
        try {
          sessionStorage.removeItem(key);
        } catch {
          /* The retained rejected request is safe to replay. */
        }
        setPending(null);
        setPreview(null);
        setMessage(`${e.message} Refresh and preview again.`);
      } else
        setMessage(
          'The outcome is not confirmed. Retry this same trade to retrieve its receipt or finish it once. Sign in again if your session expired.',
        );
    } finally {
      try {
        await onRefresh();
      } catch {
        if (committed)
          setMessage(
            'Trade confirmed. Balances could not be refreshed; use Refresh data before your next trade.',
          );
      }
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="work-card trade-card" aria-labelledby="trade-title">
      <p className="eyebrow">Virtual shares</p>
      <h2 id="trade-title">Place a trade</h2>
      {live ? (
        <p>
          Current share price: {money(player.priceCents)}. Each trade moves the
          price until his team's first {gameStart} of the week, and a larger
          order pays a little more for each share it adds. No real money is
          involved.
        </p>
      ) : (
        <p>
          Posted share price: {money(player.priceCents)}. No real money is
          involved.
        </p>
      )}
      {recovery.error && <p role="alert">{recovery.error}</p>}
      {pending ? (
        <div className="trade-confirm">
          <h3>Unconfirmed trade</h3>
          <p>
            {pending.side === 'BUY' ? 'Buy' : 'Sell'} {pending.quantity} shares.
            The original request is saved in this tab.
          </p>
          <button
            className="button button-dark"
            disabled={busy}
            onClick={() => void execute()}
          >
            {busy ? 'Checking trade...' : 'Retry same trade'}
          </button>
          <Link to="/account">Manage sign-in</Link>
        </div>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void requestPreview();
            }}
          >
            <div className="field-grid">
              <label>
                Action
                <select
                  value={side}
                  disabled={busy}
                  onChange={(e) => {
                    setSide(e.target.value as 'BUY' | 'SELL');
                    setPreview(null);
                    setMessage('');
                  }}
                >
                  <option value="BUY">Buy</option>
                  <option value="SELL">Sell</option>
                </select>
              </label>
              <label>
                Whole shares
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={quantity}
                  disabled={busy}
                  onChange={(e) => {
                    setQuantity(e.target.value);
                    setPreview(null);
                    setMessage('');
                  }}
                />
              </label>
            </div>
            {unavailable && <p role="status">{unavailable}</p>}
            <button
              className="button button-dark"
              disabled={busy || !!unavailable || !!recovery.error}
              type="submit"
            >
              {busy ? 'Please wait...' : 'Preview trade'}
            </button>
          </form>
          {preview &&
            (preview.priceVersionId !== version ? (
              <p role="alert">Prices changed. Request a new preview.</p>
            ) : (
              <div className="trade-confirm">
                <h3>
                  Review your {preview.side === 'BUY' ? 'purchase' : 'sale'}
                </h3>
                {preview.livePricing ? (
                  <p>
                    {preview.quantity} shares at an average of{' '}
                    {money(preview.priceCents)} each. The price becomes{' '}
                    {money(preview.nextQuoteCents)} after this trade. If other
                    trades move it before you confirm, this trade stops instead
                    of{' '}
                    {preview.side === 'BUY' ? 'costing more' : 'returning less'}
                    .
                  </p>
                ) : (
                  <p>
                    {preview.quantity} shares at {money(preview.priceCents)}{' '}
                    each.
                  </p>
                )}
                <dl className="facts">
                  <div>
                    <dt>{preview.side === 'BUY' ? 'Cost' : 'Proceeds'}</dt>
                    <dd>{money(preview.amountCents)}</dd>
                  </div>
                  <div>
                    <dt>Cash after trade</dt>
                    <dd>{money(preview.remainingCashCents)}</dd>
                  </div>
                  <div>
                    <dt>Shares after trade</dt>
                    <dd>{preview.resultingQuantity}</dd>
                  </div>
                </dl>
                {preview.violations.map((v) => (
                  <p role="alert" key={v.code}>
                    {v.message}
                  </p>
                ))}
                {preview.allowed && (
                  <button
                    className="button button-dark"
                    disabled={busy || !!unavailable}
                    onClick={() => void execute()}
                  >
                    Confirm {preview.side === 'BUY' ? 'purchase' : 'sale'}
                  </button>
                )}
                <button
                  className="button button-light"
                  disabled={busy}
                  onClick={() => setPreview(null)}
                >
                  Cancel preview
                </button>
              </div>
            ))}
        </>
      )}
      {message && (
        <p className="form-message" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
