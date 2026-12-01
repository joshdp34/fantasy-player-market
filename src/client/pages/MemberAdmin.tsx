import { useCallback, useEffect, useState } from 'react';
import { api, dollars } from '../api/request';

interface MemberRow {
  user_id: string;
  username: string | null;
  display_name: string;
  is_sim: number;
  status: string;
}
interface Detail {
  member: {
    userId: string;
    username: string | null;
    isSim: number;
    status: string;
    joinedAt: number;
    startingCashCents: number;
    cashCents: number;
  };
  portfolio: {
    totalValueCents: number;
    holdingsValueCents: number;
    totalGainCents: number;
    holdings: {
      playerId: string;
      name: string;
      position: string;
      quantity: number;
      priceCents: number;
      valueCents: number;
      basisCents: number;
      unrealizedGainCents: number;
    }[];
  } | null;
  portfolioError: string | null;
  orders: {
    id: string;
    name: string;
    side: string;
    quantity: number;
    status: string;
    filledQuantity: number | null;
    fillPriceCents: number | null;
    message: string | null;
    createdAt: number;
  }[];
  trades: {
    id: string;
    name: string;
    side: string;
    quantity: number;
    priceCents: number;
    amountCents: number;
    executedAt: number;
    season: number;
    week: number;
  }[];
}

const when = (value: number) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Chicago',
  }).format(value);

/** Read-only view of any member, including simulated users (D29). */
export function MemberViewer({ competitionId }: { competitionId: string }) {
  const base = `/api/admin/competitions/${encodeURIComponent(competitionId)}`;
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void api<{ members: MemberRow[] }>(`${base}/members`, controller.signal)
      .then((result) => setMembers(result.members))
      .catch((e) => {
        if (!controller.signal.aborted) setError((e as Error).message);
      });
    return () => controller.abort();
  }, [base]);
  const load = useCallback(
    async (userId: string, signal?: AbortSignal) => {
      const result = await api<Detail>(
        `${base}/members/${encodeURIComponent(userId)}/detail`,
        signal,
      );
      if (!signal?.aborted) setDetail(result);
    },
    [base],
  );
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    // load sets state only after the awaited response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setError('');
    void load(selected, controller.signal).catch((e) => {
      if (!controller.signal.aborted) setError((e as Error).message);
    });
    return () => controller.abort();
  }, [selected, load]);
  const label = (m: MemberRow) =>
    `${m.username ?? m.display_name}${m.is_sim ? ' (simulated)' : ''}${m.status !== 'ACTIVE' ? ` / ${m.status.toLowerCase()}` : ''}`;
  const shown = detail?.member.userId === selected ? detail : null;
  return (
    <section className="account-card" aria-labelledby="member-viewer-title">
      <h2 id="member-viewer-title">Member portfolios</h2>
      <p>
        View any member's portfolio, orders and trades. Values use the current
        published prices. This view is read-only.
      </p>
      {error && <p role="alert">{error}</p>}
      <label htmlFor="member-viewer-select">Member</label>
      <select
        id="member-viewer-select"
        value={selected}
        onChange={(e) => setSelected(e.target.value)}
      >
        <option value="">Choose a member ({members.length})</option>
        {members.map((m) => (
          <option key={m.user_id} value={m.user_id}>
            {label(m)}
          </option>
        ))}
      </select>
      {selected && !shown && !error && <p role="status">Loading member...</p>}
      {shown && (
        <>
          <p>
            {shown.member.username ?? shown.member.userId}
            {shown.member.isSim ? ' (simulated)' : ''} /{' '}
            {shown.member.status.toLowerCase()} / joined{' '}
            {when(shown.member.joinedAt)} CT / started with{' '}
            {dollars(shown.member.startingCashCents)}
          </p>
          <h3>Portfolio</h3>
          {shown.portfolio ? (
            <>
              <p>
                Total {dollars(shown.portfolio.totalValueCents)} / cash{' '}
                {dollars(shown.member.cashCents)} / holdings{' '}
                {dollars(shown.portfolio.holdingsValueCents)} / gain{' '}
                {dollars(shown.portfolio.totalGainCents)}
              </p>
              {shown.portfolio.holdings.length === 0 ? (
                <p>No holdings.</p>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <caption className="sr-only">Holdings</caption>
                    <thead>
                      <tr>
                        <th scope="col">Player</th>
                        <th scope="col">Shares</th>
                        <th scope="col">Price</th>
                        <th scope="col">Value</th>
                        <th scope="col">Cost basis</th>
                        <th scope="col">Gain</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...shown.portfolio.holdings]
                        .sort((a, b) => b.valueCents - a.valueCents)
                        .map((h) => (
                          <tr key={h.playerId}>
                            <th scope="row">
                              {h.name} ({h.position})
                            </th>
                            <td>{h.quantity}</td>
                            <td>{dollars(h.priceCents)}</td>
                            <td>{dollars(h.valueCents)}</td>
                            <td>{dollars(h.basisCents)}</td>
                            <td>{dollars(h.unrealizedGainCents)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : (
            <p>{shown.portfolioError ?? 'The portfolio is unavailable.'}</p>
          )}
          <h3>Orders</h3>
          {shown.orders.length === 0 ? (
            <p>No orders.</p>
          ) : (
            <ul className="account-list" aria-label="Member orders">
              {shown.orders.map((o) => (
                <li key={o.id}>
                  <p>
                    {when(o.createdAt)} CT / {o.side === 'BUY' ? 'Buy' : 'Sell'}{' '}
                    {o.quantity} {o.name} /{' '}
                    {o.status === 'FILLED'
                      ? `filled ${o.filledQuantity} at ${dollars(o.fillPriceCents ?? 0)}`
                      : o.status.toLowerCase()}
                    {o.message ? ` / ${o.message}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <h3>Trades ({shown.trades.length})</h3>
          {shown.trades.length === 0 ? (
            <p>No trades.</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <caption className="sr-only">Trades, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">Time (CT)</th>
                    <th scope="col">Week</th>
                    <th scope="col">Trade</th>
                    <th scope="col">Price</th>
                    <th scope="col">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.trades.map((t) => (
                    <tr key={t.id}>
                      <td>{when(t.executedAt)}</td>
                      <td>
                        {t.season} week {t.week}
                      </td>
                      <th scope="row">
                        {t.side === 'BUY' ? 'Buy' : 'Sell'} {t.quantity}{' '}
                        {t.name}
                      </th>
                      <td>{dollars(t.priceCents)}</td>
                      <td>{dollars(t.amountCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
