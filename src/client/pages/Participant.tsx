import { useCallback, useEffect, useRef, useState } from 'react';
import { OrderList } from '../components/OrderForm';
import { Link, NavLink, useNavigate, useParams } from 'react-router-dom';
import {
  api,
  ApiError,
  base,
  money,
  path,
  percent,
  time,
  type Market,
  type Membership,
  type Session,
  type Portfolio,
  type History,
  type TradePage,
  type Rankings,
} from '../api/participant';
import { ColumnHeading } from '../components/ColumnHeading';
import { nextSort, sortRows, type TableSort } from '../table-sort';
import { DataFreshness } from '../components/DataFreshness';
import { HistoryChart } from '../components/HistoryChart';
import { PriceCalculator } from '../components/PriceCalculator';
import { PlayerResearch, PlayerMarket } from './PlayerResearch';
import { RankingTable } from './Rankings';
import {
  returnReason,
  seasonLabel,
  sportOf,
  teamLabel,
  isLocked,
} from '../api/participant';
import { RecentPoints } from '../components/RecentPoints';

interface Bundle {
  market: Market;
  portfolio: Portfolio;
  history: History;
  trades: TradePage;
  rankings: Rankings[];
  receivedAt: number;
}
export function Participant({
  competitionId,
  session,
  memberships,
}: {
  competitionId: string;
  session: Session;
  memberships: Membership[];
}) {
  const { view = 'dashboard', playerId } = useParams(),
    navigate = useNavigate();
  const [data, setData] = useState<Bundle | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [now, setNow] = useState(() => Date.now());
  const inFlight = useRef<Promise<void> | null>(null),
    alive = useRef(false);
  const load = useCallback(async () => {
    if (inFlight.current) {
      try {
        await inFlight.current;
      } catch {
        /* A manual refresh still gets a fresh request. */
      }
    }
    if (!alive.current) return;
    const operation = (async () => {
      setBusy(true);
      try {
        const identity = await api<Session>('/api/auth/me');
        if (identity.user?.id !== session.user?.id)
          throw new ApiError(
            401,
            'SESSION_CHANGED',
            'Your sign-in changed. Open your account and reload this competition.',
          );
        for (let attempt = 0; attempt < 3; attempt++) {
          const market = await api<Market>(`${base(competitionId)}/market`);
          const [portfolio, history, trades, ...rankings] = await Promise.all([
            api<Portfolio>(`${base(competitionId)}/portfolio`),
            api<History>(`${base(competitionId)}/portfolio/history`),
            api<TradePage>(`${base(competitionId)}/trades?limit=20`),
            ...(
              [
                'live',
                'season',
                'weekly',
                'four-week',
                'season-to-date',
              ] as const
            ).map((window) =>
              api<Rankings>(
                `${base(competitionId)}/leaderboard?window=${window}&priceVersionId=${encodeURIComponent(market.priceVersionId)}`,
              ),
            ),
          ]);
          const latest = await api<Market>(`${base(competitionId)}/market`);
          if (portfolio.member.user_id !== session.user?.id)
            throw new ApiError(
              401,
              'SESSION_CHANGED',
              'Your sign-in changed. Open your account and reload this competition.',
            );
          if (
            portfolio.priceVersionId !== market.priceVersionId ||
            latest.priceVersionId !== market.priceVersionId ||
            latest.periodId !== market.periodId
          )
            continue;
          if (alive.current) {
            setData({
              market: latest,
              portfolio,
              history,
              trades,
              rankings,
              receivedAt: Date.now(),
            });
            setError('');
          }
          return;
        }
        throw new Error(
          'Publication is in progress. Refresh data in a moment.',
        );
      } catch (e) {
        if (alive.current) {
          setError(
            e instanceof Error
              ? e.message
              : 'Competition data could not be loaded.',
          );
          if (e instanceof ApiError && [401, 403, 404].includes(e.status))
            setData(null);
        }
        throw e;
      } finally {
        if (alive.current) setBusy(false);
      }
    })();
    inFlight.current = operation;
    try {
      await operation;
    } finally {
      if (inFlight.current === operation) inFlight.current = null;
    }
  }, [competitionId, session.user]);
  useEffect(() => {
    alive.current = true;
    const refresh = () => {
      if (!inFlight.current && document.visibilityState === 'visible')
        void load().catch(() => {});
    };
    refresh();
    const poll = setInterval(refresh, 30000),
      tick = setInterval(() => setNow(Date.now()), 1000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      alive.current = false;
      clearInterval(poll);
      clearInterval(tick);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);
  const member = memberships.find((m) => m.id === competitionId)!;
  const market = data?.market;
  const sport = sportOf(market?.league);
  const serverNow = data ? now + data.market.serverNow - data.receivedAt : now;
  const expired =
    market &&
    market.scheduleExpiresAt !== null &&
    serverNow >= market.scheduleExpiresAt;
  const status =
    market?.status === 'OPEN'
      ? serverNow >= market.cutoff
        ? 'LOCKED'
        : expired
          ? 'PAUSED'
          : 'OPEN'
      : market?.status;
  const blocked = error
    ? 'Data could not be refreshed. Refresh data before a new trade.'
    : busy
      ? 'Refreshing account data...'
      : market?.memberStatus === 'SUSPENDED'
        ? 'Your membership is suspended. Your portfolio remains available to read.'
        : status === 'OFFSEASON'
          ? 'The regular season is over. Trading reopens with week 1 of the next season.'
          : status !== 'OPEN'
            ? 'Trading is closed for this period.'
            : '';
  // D28: between a week's close and its settlement, members place orders.
  // D35: they also order a player who is locked while the week is open.
  const researched = playerId
    ? market?.prices.find((p) => p.playerId === playerId)
    : undefined;
  const playerLocked =
    status === 'OPEN' &&
    !!researched &&
    !!market &&
    isLocked(researched, market, serverNow);
  const orderable =
    !error &&
    market?.memberStatus === 'ACTIVE' &&
    (status === 'LOCKED' || status === 'SETTLING' || playerLocked);
  const titles: Record<string, string> = {
    dashboard: 'Your season at a glance',
    market: 'The player market',
    portfolio: 'Your portfolio',
    rankings: 'Standings',
    rules: 'Competition rules',
  };
  return (
    <section className="page-section participant">
      <div className="participant-heading">
        <div>
          <p className="eyebrow">
            {seasonLabel(member.league, member.season)} / {sport.name} player
            market
          </p>
          <h1>
            {playerId ? 'Player research' : (titles[view] ?? 'Page not found')}
          </h1>
        </div>
        <label>
          Competition
          <select
            aria-label="Competition"
            value={competitionId}
            onChange={(e) => navigate(path(e.target.value))}
          >
            {memberships.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <nav className="competition-nav" aria-label="Competition navigation">
        {['dashboard', 'market', 'portfolio', 'rankings', 'rules'].map((v) => (
          <NavLink key={v} to={path(competitionId, v)}>
            {v === 'dashboard'
              ? 'Dashboard'
              : v === 'rankings'
                ? 'Rankings'
                : v[0]!.toUpperCase() + v.slice(1)}
          </NavLink>
        ))}
      </nav>
      {error && (
        <div className="notice" role="alert">
          <p>{error}</p>
          <p>Any values below are from the last successful refresh.</p>
        </div>
      )}
      <div className="market-status">
        <div>
          <span className="status-pill">{status ?? 'Market unavailable'}</span>
          {market && status === 'OFFSEASON' && (
            <span>
              {' '}
              {seasonLabel(market.league, market.season)} season complete ·
              Prices hold until next season
            </span>
          )}
          {market && status !== 'OFFSEASON' && (
            <span>
              {' '}
              Week {market.week} · Players lock at their first {sport.gameStart}{' '}
              · Week closes {time(market.cutoff)} CT
            </span>
          )}{' '}
          {status === 'OPEN' && market && (
            <span className="countdown">
              {Math.max(0, Math.floor((market.cutoff - serverNow) / 3600000))}h{' '}
              {Math.max(
                0,
                Math.floor(((market.cutoff - serverNow) % 3600000) / 60000),
              )}
              m left in the week
            </span>
          )}
        </div>
        <button
          className="button button-light"
          disabled={busy}
          onClick={() => void load().catch(() => {})}
        >
          {busy ? 'Refreshing...' : 'Refresh data'}
        </button>
      </div>
      {!data && !error && <p role="status">Loading your competition...</p>}
      {!data && error && (
        <p>
          <Link to="/account">Check your account</Link> or return to{' '}
          <Link to="/competitions">your competitions</Link>. A new competition
          needs its first published market.
        </p>
      )}
      {data && (
        <>
          {market?.memberStatus === 'SUSPENDED' && (
            <p className="notice">
              Your membership is suspended. Holdings continue to receive
              valuations. Trading is unavailable.
            </p>
          )}
          <p className="data-caption">
            Prices published {time(data.market.publishedAt)} CT. Cash and
            holdings checked {time(data.portfolio.asOf)} CT. All amounts are
            virtual.
          </p>
          {playerId ? (
            <PlayerResearch
              key={`${session.user!.id}:${competitionId}:${playerId}`}
              playerId={playerId}
              competitionId={competitionId}
              market={data.market}
              portfolio={data.portfolio}
              session={session}
              blocked={
                blocked ||
                (playerLocked
                  ? `This player's ${sport.gameStart} this week has started. Place an order below; it fills after the week settles.`
                  : '')
              }
              orderable={orderable}
              refresh={load}
            />
          ) : view === 'dashboard' ? (
            <Dashboard data={data} userId={session.user!.id} />
          ) : view === 'market' ? (
            <>
              {orderable && (
                <p className="notice" role="status">
                  Week {market!.week} is closed while its last games are played.
                  Choose a player to place an order. Orders fill after this week
                  settles, starting from next week's opening prices.
                </p>
              )}
              {status === 'OPEN' && (
                <p className="notice" role="status">
                  Each player locks at his team's first {sport.gameStart} this
                  week. Choose a locked player to place an order; it fills after
                  the week settles.
                </p>
              )}
              <PlayerMarket
                competitionId={competitionId}
                players={data.market.prices}
                league={data.market.league}
                cutoff={data.market.cutoff}
                now={serverNow}
              />
            </>
          ) : view === 'portfolio' ? (
            <>
              <PortfolioView data={data} userId={session.user!.id} />
              <OrderList competitionId={competitionId} session={session} />
            </>
          ) : view === 'rankings' ? (
            <RankingTable
              rankings={data.rankings}
              userId={session.user!.id}
              offseason={status === 'OFFSEASON'}
            />
          ) : view === 'rules' ? (
            <>
              <section className="work-card">
                <h2>One portfolio for the season</h2>
                <p>
                  Trade whole shares in a player until his team's first{' '}
                  {sport.gameStart} of the week, when he locks. The week closes
                  at its last {sport.gameStart}.{' '}
                  {data.market.formulaVersion === 'fpm-v2'
                    ? `Until a player locks, each trade moves his price: buying raises it and selling lowers it, by up to 15% a week.`
                    : 'This week trades at published prices; demand changes the price when the week settles.'}{' '}
                  Your starting virtual cash is{' '}
                  {money(data.portfolio.startingCashCents)}. Cash and shares
                  carry forward each week until the season ends after week{' '}
                  {data.market.finalWeek ?? 18}. Late entrants join the overall
                  standings; weekly and four-week returns require full periods
                  after joining.
                </p>
                <p>
                  You can place orders for a locked player, and for any player
                  after the week closes. They fill after the week settles,
                  oldest first, starting from the next week's opening prices.
                  Settlement publishes automatically once every game is final
                  and the data checks pass.
                </p>
                <p>
                  {sport.publication === 'TUESDAY'
                    ? 'A delayed or canceled game locks its two teams at once, and a canceled game requires an administrator resolution. Publication on Tuesday or later opens the next week.'
                    : `Locks use scheduled regular-season games; postponed and canceled games do not count. Once every game is final, publication opens the next week at once, and conference tournament and postseason games are not scored.`}
                </p>
                <p>
                  <Link to="/rules">Read the general trading rules</Link>.
                </p>
              </section>
              <PriceCalculator
                pricing={data.market.pricing}
                scoring={data.market.scoring}
                league={data.market.league}
              />
            </>
          ) : (
            <p>This competition page does not exist.</p>
          )}
          <DataFreshness
            refreshToken={data.receivedAt}
            league={data.market.league}
          />
        </>
      )}
    </section>
  );
}

function Metrics({ data, userId }: { data: Bundle; userId: string }) {
  const p = data.portfolio,
    weekly = data.rankings
      .find((r) => r.window === 'weekly')
      ?.rows.find((r) => r.userId === userId);
  return (
    <div className="metric-grid">
      <article>
        <span>Portfolio value</span>
        <strong>{money(p.totalValueCents)}</strong>
        <small>{money(p.totalGainCents)} season gain</small>
      </article>
      <article>
        <span>Available cash</span>
        <strong>{money(p.cashCents)}</strong>
        <small>{p.cashAllocationPercent?.toFixed(1)}% of portfolio</small>
      </article>
      <article>
        <span>Season return</span>
        <strong>{percent(p.seasonReturnPercent)}</strong>
        <small>Against {money(p.startingCashCents)}</small>
      </article>
      <article>
        <span>Last published weekly return</span>
        <strong>{percent(weekly?.returnPercent)}</strong>
        <small>{returnReason(weekly?.unavailableReason ?? null)}</small>
      </article>
    </div>
  );
}
function Dashboard({ data, userId }: { data: Bundle; userId: string }) {
  const id = data.market.competitionId,
    changed = data.market.prices
      .filter((p) => p.changePercent !== null)
      .sort((a, b) => b.changePercent! - a.changePercent!);
  return (
    <>
      <Metrics data={data} userId={userId} />
      <div className="workspace-grid">
        <section className="work-card">
          <div className="section-heading">
            <h2>Last published movers</h2>
            <Link to={path(id, 'market')}>Research players →</Link>
          </div>
          {!changed.length ? (
            <p>Movers appear after the first weekly publication.</p>
          ) : (
            <div className="movers-grid">
              {[
                {
                  title: 'Gainers',
                  rows: changed.filter((p) => p.changePercent! > 0).slice(0, 3),
                },
                {
                  title: 'Decliners',
                  rows: changed
                    .filter((p) => p.changePercent! < 0)
                    .reverse()
                    .slice(0, 3),
                },
              ].map((group) => (
                <div key={group.title}>
                  <h3>{group.title}</h3>
                  {!group.rows.length && <p>None this period.</p>}
                  {group.rows.map((p) => (
                    <Link
                      className="mover"
                      key={p.playerId}
                      to={path(id, `players/${encodeURIComponent(p.playerId)}`)}
                    >
                      <span>
                        {p.name}
                        <small>
                          {p.position} · {teamLabel(p)}
                        </small>
                      </span>
                      <span>{percent(p.changePercent)}</span>
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="work-card">
          <h2>Your next move</h2>
          <p>
            Compare recent fantasy points with published prices. A target is a
            calculation input, not a promised future price.
          </p>
          <Link className="button button-dark" to={path(id, 'market')}>
            Explore players
          </Link>
          <Link className="text-link" to={path(id, 'rankings')}>
            View standings
          </Link>
        </section>
      </div>
      <section className="work-card">
        <h2>Recent transactions</h2>
        <Transactions data={data} initial={data.trades} compact />
      </section>
    </>
  );
}
const PORTFOLIO_COLUMNS = [
  [
    'name',
    'Player',
    'A player you own shares in. Select a name to see research and trade.',
  ],
  ['team', 'Team', "The player's current team."],
  ['quantity', 'Shares', 'How many shares of this player you own.'],
  [
    'averageCostCents',
    'Average cost',
    'What you paid per share, on average, for the shares you still own. Selling part of a position keeps this average.',
  ],
  [
    'priceCents',
    'Price',
    "The published price used to value your portfolio: this week's opening price. It updates when the week settles.",
  ],
  ['valueCents', 'Value', 'Shares times price.'],
  [
    'unrealizedGainCents',
    'Unrealized gain',
    'Value minus what you paid for the shares you still own. It becomes a realized gain when you sell.',
  ],
  [
    'unrealizedReturnPercent',
    'Return',
    'Unrealized gain as a percentage of what you paid for these shares.',
  ],
  [
    'allocationPercent',
    'Allocation',
    'This position as a share of your total portfolio value, including cash. A purchase cannot take one player above 20%.',
  ],
] as const;
type HoldingKey = (typeof PORTFOLIO_COLUMNS)[number][0];
function PortfolioView({ data, userId }: { data: Bundle; userId: string }) {
  const p = data.portfolio,
    largest = [...p.holdings].sort((a, b) => b.valueCents - a.valueCents)[0];
  const [sort, setSort] = useState<TableSort<HoldingKey>>({
    key: 'unrealizedReturnPercent',
    direction: 'descending',
  });
  // Team and recent games come from the market rows, which use the same
  // published price version as the portfolio.
  const players = new Map(data.market.prices.map((m) => [m.playerId, m]));
  const team = (playerId: string) => {
    const player = players.get(playerId);
    return player ? teamLabel(player) : 'No team';
  };
  const holdings = sortRows(
    p.holdings,
    (h) => (sort.key === 'team' ? team(h.playerId) : h[sort.key]),
    sort.direction,
    (a, b) => a.name.localeCompare(b.name),
  );
  return (
    <>
      <Metrics data={data} userId={userId} />
      <div className="workspace-grid">
        <section className="work-card">
          <HistoryChart
            title="Published portfolio value"
            rows={data.history.snapshots.map((s) => ({
              label: `Period ${s.period}`,
              cents: s.totalCents,
            }))}
          />
        </section>
        <section className="work-card">
          <h2>Portfolio allocation</h2>
          <dl className="facts">
            <div>
              <dt>Cash</dt>
              <dd>{percent(p.cashAllocationPercent)}</dd>
            </div>
            {p.positionAllocation.map((a) => (
              <div key={a.position}>
                <dt>{a.position}</dt>
                <dd>{percent(a.allocationPercent)}</dd>
              </div>
            ))}
            <div>
              <dt>Realized gain</dt>
              <dd>{money(p.realizedGainCents)}</dd>
            </div>
            <div>
              <dt>Unrealized gain</dt>
              <dd>{money(p.unrealizedGainCents)}</dd>
            </div>
          </dl>
          <p>
            Largest holding:{' '}
            {largest
              ? `${largest.name}, ${largest.allocationPercent?.toFixed(1)}%`
              : 'No holdings yet'}
            .
          </p>
        </section>
      </div>
      <section className="work-card">
        <h2>Your holdings</h2>
        {!p.holdings.length ? (
          <p>
            Your portfolio is all cash.{' '}
            <Link to={path(data.market.competitionId, 'market')}>
              Explore the market
            </Link>{' '}
            to research a first position.
          </p>
        ) : (
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label="Holdings"
          >
            <table>
              <caption className="sr-only">
                Your holdings at published prices
              </caption>
              <thead>
                <tr>
                  {PORTFOLIO_COLUMNS.map(([key, label, description]) => (
                    <ColumnHeading
                      key={key}
                      label={label}
                      description={description}
                      sort={{
                        direction: sort.key === key ? sort.direction : null,
                        onSort: () =>
                          setSort((s) =>
                            nextSort(s, key, key === 'name' || key === 'team'),
                          ),
                      }}
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {holdings.map((h) => (
                  <tr key={h.playerId}>
                    <th scope="row">
                      <RecentPoints
                        games={players.get(h.playerId)?.recentGames}
                      >
                        <Link
                          to={path(
                            data.market.competitionId,
                            `players/${encodeURIComponent(h.playerId)}`,
                          )}
                        >
                          {h.name}
                        </Link>
                      </RecentPoints>
                    </th>
                    <td>{team(h.playerId)}</td>
                    <td>{h.quantity}</td>
                    <td>{money(h.averageCostCents)}</td>
                    <td>{money(h.priceCents)}</td>
                    <td>{money(h.valueCents)}</td>
                    <td>{money(h.unrealizedGainCents)}</td>
                    <td>{percent(h.unrealizedReturnPercent)}</td>
                    <td>{percent(h.allocationPercent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="work-card">
        <h2>Trade history</h2>
        <Transactions
          key={data.trades.trades[0]?.id ?? 'empty'}
          data={data}
          initial={data.trades}
        />
      </section>
    </>
  );
}
function Transactions({
  data,
  initial,
  compact = false,
}: {
  data: Bundle;
  initial: TradePage;
  compact?: boolean;
}) {
  const [page, setPage] = useState(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const rows = compact ? initial.trades.slice(0, 5) : page.trades;
  async function more() {
    setBusy(true);
    try {
      const next = await api<TradePage>(
        `${base(data.market.competitionId)}/trades?limit=20&cursor=${encodeURIComponent(page.nextCursor!)}`,
      );
      setPage({
        trades: [
          ...page.trades,
          ...next.trades.filter((t) => !page.trades.some((p) => p.id === t.id)),
        ],
        nextCursor: next.nextCursor,
      });
      setError('');
    } catch {
      setError('History could not be loaded. Try again.');
    } finally {
      setBusy(false);
    }
  }
  if (!rows.length) return <p>No trades yet.</p>;
  return (
    <>
      <div
        className="table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Transactions"
      >
        <table>
          <caption className="sr-only">
            Executed trades in virtual dollars
          </caption>
          <thead>
            <tr>
              {[
                'Player',
                'Action',
                'Shares',
                'Price',
                'Amount',
                'Realized gain',
                'Executed (CT)',
              ].map((h) => (
                <th scope="col" key={h}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id}>
                <th scope="row">
                  <Link
                    to={path(
                      data.market.competitionId,
                      `players/${encodeURIComponent(t.playerId)}`,
                    )}
                  >
                    {data.market.prices.find((p) => p.playerId === t.playerId)
                      ?.name ?? t.playerId}
                  </Link>
                </th>
                <td>{t.side === 'BUY' ? 'Buy' : 'Sell'}</td>
                <td>{t.quantity}</td>
                <td>{money(t.priceCents)}</td>
                <td>{money(t.amountCents)}</td>
                <td>{t.side === 'SELL' ? money(t.realizedGainCents) : '—'}</td>
                <td>{time(t.executedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <p role="alert">{error}</p>}
      {!compact && page.nextCursor && (
        <button
          className="button button-light"
          disabled={busy}
          onClick={() => void more()}
        >
          {busy ? 'Loading...' : 'Load more trades'}
        </button>
      )}
    </>
  );
}
