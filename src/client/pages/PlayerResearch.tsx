import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  api,
  base,
  path,
  money,
  percent,
  time,
  type Player,
  type Market,
  type Portfolio,
  type PlayerDetail,
  type Session,
} from '../api/participant';
import { HistoryChart } from '../components/HistoryChart';
import { TradeForm } from '../components/TradeForm';
import { OrderForm, OrderList } from '../components/OrderForm';

const gap = (p: Player) =>
  (100 * (p.targetDollars * 100 - p.priceCents)) / p.priceCents;
export function PlayerMarket({
  competitionId,
  players,
}: {
  competitionId: string;
  players: Player[];
}) {
  const [search, setSearch] = useState(''),
    [position, setPosition] = useState(''),
    [team, setTeam] = useState(''),
    [min, setMin] = useState(''),
    [max, setMax] = useState(''),
    [sort, setSort] = useState('name'),
    [direction, setDirection] = useState('asc');
  function numeric(p: Player) {
    return sort === 'gap'
      ? gap(p)
      : p[
          sort as
            | 'priceCents'
            | 'changePercent'
            | 'recentPoints'
            | 'closedDemand'
            | 'closedVolume'
            | 'targetDollars'
        ];
  }
  const rows = players
    .filter(
      (p) =>
        p.name.toLowerCase().includes(search.toLowerCase()) &&
        (!position || p.position === position) &&
        (!team || p.team === team) &&
        (!min || p.priceCents >= Number(min) * 100) &&
        (!max || p.priceCents <= Number(max) * 100),
    )
    .sort((a, b) => {
      let result: number;
      if (['name', 'position', 'team'].includes(sort))
        result = String(
          a[sort as 'name' | 'position' | 'team'] ?? '',
        ).localeCompare(String(b[sort as 'name' | 'position' | 'team'] ?? ''));
      else {
        const av = numeric(a),
          bv = numeric(b);
        if (av === null || bv === null)
          return Number(av === null) - Number(bv === null);
        result = av - bv;
      }
      return (
        (direction === 'asc' ? result : -result) ||
        a.playerId.localeCompare(b.playerId)
      );
    });
  return (
    <section className="work-card">
      <h2>Research the market</h2>
      <p>
        Demand and volume describe the last published settlement. Value gap
        compares the performance target with today's posted price.
      </p>
      <div className="market-filters">
        <label>
          Find a player
          <input
            type="search"
            placeholder="Search by name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label>
          Position
          <select
            value={position}
            onChange={(e) => setPosition(e.target.value)}
          >
            <option value="">All positions</option>
            {[...new Set(players.map((p) => p.position))].sort().map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label>
          Team
          <select value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="">All teams</option>
            {[
              ...new Set(
                players.map((p) => p.team).filter((p): p is string => !!p),
              ),
            ]
              .sort()
              .map((p) => (
                <option key={p}>{p}</option>
              ))}
          </select>
        </label>
        <label>
          Minimum price ($)
          <input
            type="number"
            min="0"
            step="0.01"
            value={min}
            onChange={(e) => setMin(e.target.value)}
          />
        </label>
        <label>
          Maximum price ($)
          <input
            type="number"
            min="0"
            step="0.01"
            value={max}
            onChange={(e) => setMax(e.target.value)}
          />
        </label>
        <label>
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            {Object.entries({
              name: 'Name',
              position: 'Position',
              team: 'Team',
              priceCents: 'Share price',
              changePercent: 'Weekly change',
              recentPoints: 'Recent points',
              closedDemand: 'Closed demand',
              closedVolume: 'Closed volume',
              targetDollars: 'Target price',
              gap: 'Value gap',
            }).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Order
          <select
            value={direction}
            onChange={(e) => setDirection(e.target.value)}
          >
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
        </label>
        <button
          className="button button-light"
          onClick={() => {
            setSearch('');
            setPosition('');
            setTeam('');
            setMin('');
            setMax('');
            setSort('name');
            setDirection('asc');
          }}
        >
          Reset filters
        </button>
      </div>
      <p role="status">
        {rows.length} {rows.length === 1 ? 'player' : 'players'} found
      </p>
      {!rows.length ? (
        <p>No players match these filters.</p>
      ) : (
        <div
          className="table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Player market"
        >
          <table>
            <caption className="sr-only">
              Published player market in virtual dollars
            </caption>
            <thead>
              <tr>
                {[
                  'Player',
                  'Position',
                  'Team',
                  'Price',
                  'Weekly change',
                  'Recent points',
                  'Target',
                  'Value gap',
                  'Closed demand',
                  'Closed volume',
                ].map((h) => (
                  <th scope="col" key={h}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.playerId}>
                  <th scope="row">
                    <Link
                      to={path(
                        competitionId,
                        `players/${encodeURIComponent(p.playerId)}`,
                      )}
                    >
                      {p.name}
                    </Link>
                    {p.playerStatus.toUpperCase() === 'RELEASED' && (
                      <small className="cell-note">Released · sales only</small>
                    )}
                  </th>
                  <td>
                    <span className="position-tag">{p.position}</span>
                  </td>
                  <td>{p.team ?? 'No team'}</td>
                  <td>{money(p.priceCents)}</td>
                  <td>{percent(p.changePercent)}</td>
                  <td>{p.recentPoints?.toFixed(2) ?? 'Unavailable'}</td>
                  <td>{money(p.targetDollars * 100)}</td>
                  <td>{percent(gap(p))}</td>
                  <td>{p.closedDemand?.toFixed(3) ?? 'Unavailable'}</td>
                  <td>{p.closedVolume ?? 'Unavailable'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
export function PlayerResearch({
  competitionId,
  playerId,
  market,
  portfolio,
  session,
  blocked,
  orderable = false,
  refresh,
}: {
  competitionId: string;
  playerId: string;
  market: Market;
  portfolio: Portfolio;
  session: Session;
  blocked: string;
  orderable?: boolean;
  refresh: () => Promise<void>;
}) {
  const [detail, setDetail] = useState<PlayerDetail | null>(null),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0),
    [orders, setOrders] = useState(0);
  const player = market.prices.find((p) => p.playerId === playerId),
    holding = portfolio.holdings.find((h) => h.playerId === playerId);
  useEffect(() => {
    const controller = new AbortController();
    void api<PlayerDetail>(
      `${base(competitionId)}/players/${encodeURIComponent(playerId)}?priceVersionId=${encodeURIComponent(market.priceVersionId)}`,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) {
          setDetail(value);
          setError('');
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(
            e instanceof Error ? e.message : 'Player research is unavailable.',
          );
      });
    return () => controller.abort();
  }, [competitionId, playerId, market.priceVersionId, retry]);
  if (!player)
    return (
      <p>
        This player has no published price in this competition.{' '}
        <Link to={path(competitionId, 'market')}>Return to the market</Link>.
      </p>
    );
  const current =
      detail?.priceVersionId === market.priceVersionId ? detail : null,
    e = player.explanation;
  return (
    <>
      <Link className="text-link" to={path(competitionId, 'market')}>
        ← Back to market
      </Link>
      <div className="player-heading">
        <div>
          <span className="position-tag">{player.position}</span>
          <h2>{player.name}</h2>
          <p>
            {player.team ?? 'No current team'} · {player.playerStatus}
          </p>
        </div>
        <div className="player-price">
          {money(player.priceCents)}
          <small>{percent(player.changePercent)} last weekly change</small>
        </div>
      </div>
      <div className="workspace-grid research-layout">
        <div>
          <section className="work-card">
            <h2>Price history</h2>
            {error ? (
              <div role="alert">
                <p>{error}</p>
                <button
                  className="button button-light"
                  onClick={() => setRetry((r) => r + 1)}
                >
                  Retry research
                </button>
              </div>
            ) : !current ? (
              <p role="status">Loading published history...</p>
            ) : (
              <HistoryChart
                title={`${player.name}: price and target`}
                rows={current.history.map((h) => ({
                  label: h.period === 0 ? 'Initial' : `Period ${h.period}`,
                  cents: h.priceCents,
                  targetCents: h.targetDollars * 100,
                }))}
                target
              />
            )}
          </section>
          <section className="work-card">
            <h2>Why this price?</h2>
            <dl className="facts">
              <div>
                <dt>Performance rating</dt>
                <dd>{player.rating.toFixed(4)}</dd>
              </div>
              <div>
                <dt>Performance target</dt>
                <dd>{money(player.targetDollars * 100)}</dd>
              </div>
              <div>
                <dt>Value gap</dt>
                <dd>{percent(gap(player))}</dd>
              </div>
              {e.fundamentalPrice !== undefined && (
                <div>
                  <dt>Smoothed price</dt>
                  <dd>{money(e.fundamentalPrice * 100)}</dd>
                </div>
              )}
              {e.demandAdjustment !== undefined && (
                <div>
                  <dt>Demand adjustment</dt>
                  <dd>{percent(e.demandAdjustment * 100)}</dd>
                </div>
              )}
              {e.unrestrictedPrice !== undefined && (
                <div>
                  <dt>Before bounds</dt>
                  <dd>{money(e.unrestrictedPrice * 100)}</dd>
                </div>
              )}
              {e.lowerLimitCents !== undefined && (
                <div>
                  <dt>Allowed cent range</dt>
                  <dd>
                    {money(e.lowerLimitCents)} to {money(e.upperLimitCents)}
                  </dd>
                </div>
              )}
            </dl>
            {e.fallback && (
              <p>
                No eligible history at initialization: the frozen{' '}
                {e.fallback.position} median rating was{' '}
                {e.fallback.performanceRating.toFixed(4)}.
              </p>
            )}
            {e.boundsApplied && (
              <p>
                Bounds applied:{' '}
                {Object.entries(e.boundsApplied)
                  .filter(([, applied]) => applied)
                  .map(
                    ([name]) =>
                      ({
                        absoluteFloor: 'absolute floor',
                        absoluteCeiling: 'absolute ceiling',
                        weeklyFloor: 'weekly floor',
                        weeklyCeiling: 'weekly ceiling',
                      })[name],
                  )
                  .join(', ') || 'none'}
                .
              </p>
            )}
            <p>
              The target uses recent fantasy performance. Smoothing, demand and
              price limits determine the published price. Displayed intermediate
              amounts are rounded.
            </p>
            <Link to={path(competitionId, 'rules')}>
              Explore the price calculator
            </Link>
          </section>
          <section className="work-card">
            <h2>Recent performance</h2>
            {!current ? (
              <p>
                Research data is unavailable until this price version loads.
              </p>
            ) : !current.observations.length ? (
              <p>
                No scored observations in this published price. The
                initialization median supplies the rating.
              </p>
            ) : (
              current.observations.map(({ observation: o, stats }) => (
                <details className="observation" key={o.revisionId}>
                  <summary>
                    {time(o.kickoffAt)} CT · {o.fantasyPoints.toFixed(2)} points
                    · {o.participation.replaceAll('_', ' ').toLowerCase()}
                  </summary>
                  <p>Source revision available {time(o.availableAt)} CT.</p>
                  {stats ? (
                    <div className="table-scroll">
                      <table>
                        <caption className="sr-only">
                          Raw statistics for {o.gameId}
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">Statistic</th>
                            <th scope="col">Value</th>
                            <th scope="col">Fantasy points</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(stats).map(([name, value]) => (
                            <tr key={name}>
                              <th scope="row">{name.replaceAll('_', ' ')}</th>
                              <td>{value ?? 'Unavailable'}</td>
                              <td>
                                {o.contributions?.[
                                  name as keyof typeof stats
                                ]?.toFixed(2) ?? 'Not scored'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p>
                      Raw statistics are unavailable for this observation.
                      Confirmed inactive or unused participation is scored as
                      zero.
                    </p>
                  )}
                </details>
              ))
            )}
          </section>
        </div>
        <aside>
          <section className="work-card">
            <h2>Your position</h2>
            <dl className="facts">
              <div>
                <dt>Shares</dt>
                <dd>{holding?.quantity ?? 0}</dd>
              </div>
              <div>
                <dt>Position value</dt>
                <dd>{money(holding?.valueCents ?? 0)}</dd>
              </div>
              <div>
                <dt>Cost basis</dt>
                <dd>{money(holding?.basisCents ?? 0)}</dd>
              </div>
              <div>
                <dt>Unrealized gain</dt>
                <dd>{money(holding?.unrealizedGainCents ?? 0)}</dd>
              </div>
              <div>
                <dt>Available cash</dt>
                <dd>{money(portfolio.cashCents)}</dd>
              </div>
            </dl>
          </section>
          <TradeForm
            competitionId={competitionId}
            session={session}
            player={player}
            version={market.priceVersionId}
            blocked={blocked}
            onRefresh={refresh}
          />
          {orderable && (
            <>
              <OrderForm
                competitionId={competitionId}
                session={session}
                player={player}
                onChange={() => setOrders((v) => v + 1)}
              />
              <OrderList
                competitionId={competitionId}
                session={session}
                version={orders}
              />
            </>
          )}
          <section className="work-card">
            <h2>This week's schedule</h2>
            {current?.game ? (
              <>
                <p>
                  {current.game.awayTeam} at {current.game.homeTeam}
                </p>
                <p>
                  {current.game.kickoffAt
                    ? `${time(current.game.kickoffAt)} CT`
                    : 'Kickoff unresolved'}{' '}
                  · {current.game.status.toLowerCase().replaceAll('_', ' ')}
                </p>
              </>
            ) : (
              <p>
                No confirmed game information is available here. This does not
                establish a bye.
              </p>
            )}
          </section>
          <section className="work-card">
            <h2>Last closed period</h2>
            <dl className="facts">
              <div>
                <dt>Net demand (limited to ±1)</dt>
                <dd>{player.closedDemand?.toFixed(3) ?? 'Unavailable'}</dd>
              </div>
              <div>
                <dt>Shares bought</dt>
                <dd>{e.sharesBought ?? 'Unavailable'}</dd>
              </div>
              <div>
                <dt>Shares sold</dt>
                <dd>{e.sharesSold ?? 'Unavailable'}</dd>
              </div>
              <div>
                <dt>Volume</dt>
                <dd>{player.closedVolume ?? 'Unavailable'}</dd>
              </div>
              <div>
                <dt>Opening shares</dt>
                <dd>{player.openingShares ?? 'Unavailable'}</dd>
              </div>
            </dl>
          </section>
        </aside>
      </div>
    </>
  );
}
