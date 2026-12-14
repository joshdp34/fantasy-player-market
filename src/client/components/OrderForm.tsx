import { useCallback, useEffect, useState } from 'react';
import {
  api,
  base,
  money,
  type Player,
  type Session,
} from '../api/participant';

interface Order {
  id: string;
  playerId: string;
  name: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  status: 'PENDING' | 'FILLED' | 'REJECTED' | 'CANCELLED';
  filledQuantity: number | null;
  fillPriceCents: number | null;
  message: string | null;
  createdAt: number;
}

/**
 * D28 and D35: while a week or its player is locked, members place orders
 * that fill after the week settles, starting from the next week's opening prices. Under D32 each fill
 * moves the price like any other trade.
 */
export function OrderForm({
  competitionId,
  session,
  player,
  onChange,
}: {
  competitionId: string;
  session: Session;
  player: Player;
  onChange?: () => void;
}) {
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY'),
    [quantity, setQuantity] = useState('1'),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  async function place() {
    const count = Number(quantity);
    if (!Number.isSafeInteger(count) || count < 1) {
      setMessage('Enter a positive whole-share quantity.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      await api(
        `${base(competitionId)}/orders`,
        undefined,
        {
          side,
          playerId: player.playerId,
          quantity: count,
          idempotencyKey: crypto.randomUUID(),
        },
        session.csrfToken,
      );
      setMessage(
        `Order placed: ${side === 'BUY' ? 'buy' : 'sell'} ${count} ${count === 1 ? 'share' : 'shares'} of ${player.name}. It fills after this week settles.`,
      );
      onChange?.();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="work-card" aria-labelledby="order-title">
      <h2 id="order-title">Place an order</h2>
      <p>
        This player is locked until the week settles. Orders fill after the week
        settles, oldest first, starting from next week's opening prices, so the
        price below is a guide. The current price is {money(player.priceCents)}.
      </p>
      <div className="account-card-form">
        <label htmlFor="order-side">Order</label>
        <select
          id="order-side"
          value={side}
          onChange={(e) => setSide(e.target.value as 'BUY' | 'SELL')}
        >
          <option value="BUY">Buy</option>
          <option value="SELL">Sell</option>
        </select>
        <label htmlFor="order-quantity">Shares</label>
        <input
          id="order-quantity"
          inputMode="numeric"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
        <button
          className="button button-dark"
          disabled={busy}
          onClick={() => void place()}
        >
          Place order
        </button>
      </div>
      {message && <p role="status">{message}</p>}
    </section>
  );
}

/** The member's orders, newest first, with cancellation for pending ones. */
export function OrderList({
  competitionId,
  session,
  version = 0,
}: {
  competitionId: string;
  session: Session;
  version?: number;
}) {
  const [orders, setOrders] = useState<Order[] | null>(null),
    [error, setError] = useState('');
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await api<{ orders: Order[] }>(
        `${base(competitionId)}/orders`,
        signal,
      );
      if (!signal?.aborted) setOrders(result.orders);
    },
    [competitionId],
  );
  useEffect(() => {
    const controller = new AbortController();
    // load sets state only after the awaited response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal).catch((e) => {
      if (!controller.signal.aborted) setError((e as Error).message);
    });
    return () => controller.abort();
  }, [load, version]);
  async function cancel(id: string) {
    setError('');
    try {
      await api(
        `${base(competitionId)}/orders/${encodeURIComponent(id)}/cancel`,
        undefined,
        {},
        session.csrfToken,
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  if (!orders || (orders.length === 0 && !error)) return null;
  return (
    <section className="work-card" aria-labelledby="orders-title">
      <h2 id="orders-title">Your orders</h2>
      {error && <p role="alert">{error}</p>}
      <ul className="account-list" aria-label="Orders">
        {orders.map((o) => (
          <li key={o.id}>
            <p>
              {o.side === 'BUY' ? 'Buy' : 'Sell'} {o.quantity} {o.name} /{' '}
              {o.status === 'FILLED'
                ? `filled ${o.filledQuantity} at ${money(o.fillPriceCents ?? 0)}`
                : o.status.toLowerCase()}
            </p>
            {o.message && <p>{o.message}</p>}
            {o.status === 'PENDING' && (
              <button onClick={() => void cancel(o.id)}>
                Cancel order for {o.name}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
