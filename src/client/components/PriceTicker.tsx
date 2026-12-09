import { Fragment, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  api,
  base,
  money,
  path,
  type Membership,
  type Session,
} from '../api/participant';
import type { Ticker } from '../../shared/ticker';

const REFRESH_MS = 5 * 60 * 1000;
const reducedMotion = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A scrolling strip of each position's 20 biggest price moves since last
 * week, on every page for a signed-in member. Prices are member data, so the
 * strip is hidden for visitors and accounts without a competition.
 */
export function PriceTicker() {
  const { pathname } = useLocation();
  const routeId = /^\/(?:competitions|admin)\/([^/]+)/.exec(pathname)?.[1];
  const [competitionId, setCompetitionId] = useState<string | null>(null);
  const [ticker, setTicker] = useState<Ticker | null>(null);
  const [paused, setPaused] = useState(reducedMotion);

  // Which competition to follow: the one on screen, else the first active one.
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const session = await api<Session>('/api/auth/me', controller.signal);
      if (!session.user) return setCompetitionId(null);
      const { memberships } = await api<{ memberships: Membership[] }>(
        '/api/competitions',
        controller.signal,
      );
      const open = memberships.filter((m) =>
        ['ACTIVE', 'SUSPENDED'].includes(m.status),
      );
      const id = routeId ? decodeURIComponent(routeId) : null;
      const chosen =
        open.find((m) => m.id === id) ??
        open.find((m) => m.competition_status === 'ACTIVE') ??
        open[0];
      if (!controller.signal.aborted) setCompetitionId(chosen?.id ?? null);
    })().catch(() => {
      /* The ticker is optional; the page works without it. */
    });
    return () => controller.abort();
  }, [routeId, pathname]);

  useEffect(() => {
    if (!competitionId) return;
    let controller = new AbortController();
    const load = () => {
      controller.abort();
      controller = new AbortController();
      api<Ticker>(`${base(competitionId)}/ticker`, controller.signal)
        .then(setTicker)
        .catch(() => {
          /* Keep the last strip until the next refresh. */
        });
    };
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [competitionId]);

  const count = ticker?.positions.reduce((n, p) => n + p.movers.length, 0) ?? 0;
  // After sign-out, or a switch to another competition, the old strip is hidden.
  if (!ticker || !count || ticker.competitionId !== competitionId) return null;
  const items = (copy: boolean) =>
    ticker.positions.map(({ position, movers }) => (
      <Fragment key={position}>
        <span className="ticker-position">{position}</span>
        {movers.map((m) => (
          <Link
            key={m.playerId}
            className="ticker-item"
            to={path(
              ticker.competitionId,
              `players/${encodeURIComponent(m.playerId)}`,
            )}
            tabIndex={copy ? -1 : undefined}
          >
            <span className="ticker-name">{m.name}</span>
            {m.team && <span className="ticker-team">{m.team}</span>}
            <span className="ticker-price">{money(m.priceCents)}</span>
            <span className={m.changePercent > 0 ? 'up' : 'down'}>
              <span aria-hidden="true">{m.changePercent > 0 ? '▲' : '▼'}</span>{' '}
              {m.changePercent > 0 ? '+' : ''}
              {m.changePercent.toFixed(2)}%
            </span>
          </Link>
        ))}
      </Fragment>
    ));
  return (
    <section
      className={`ticker${paused ? ' ticker-paused' : ''}`}
      aria-label={`Biggest price moves since last week, week ${ticker.week}`}
    >
      <button
        type="button"
        className="ticker-toggle"
        aria-pressed={paused}
        onClick={() => setPaused((p) => !p)}
      >
        {paused ? 'Play' : 'Pause'}
      </button>
      <div className="ticker-window">
        {/* Two copies scroll as one loop; the second is hidden from screen readers. */}
        <div
          className="ticker-track"
          style={{ animationDuration: `${Math.max(30, count * 3)}s` }}
        >
          <div className="ticker-run">{items(false)}</div>
          <div className="ticker-run" aria-hidden="true">
            {items(true)}
          </div>
        </div>
      </div>
    </section>
  );
}
