import { useEffect, useState } from 'react';
import { AdminPage } from './pages/AdminPages';
import { Link, NavLink, Route, Routes } from 'react-router-dom';
import { fetchDemoMarket } from './api/client';
import type { DemoPlayer } from '../shared/schemas';
import { DataFreshness } from './components/DataFreshness';
import { Account } from './pages/Account';
import { Competitions } from './pages/Competitions';
import { PriceCalculator } from './components/PriceCalculator';
import { PriceTicker } from './components/PriceTicker';
import { ThemeToggle } from './components/ThemeToggle';
import { Privacy, Terms } from './pages/Legal';
import './participant.css';

const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

export function App() {
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <Link className="brand" to="/" aria-label="Fantasy Player Market home">
          <span className="brand-mark">F</span>
          <span>
            FPM<span className="brand-caption">Fantasy Player Market</span>
          </span>
        </Link>
        <nav aria-label="Main navigation">
          <NavLink to="/" end>
            Overview
          </NavLink>
          <NavLink to="/market">Market</NavLink>
          <NavLink to="/competitions">Competitions</NavLink>
          <NavLink to="/portfolio">Portfolio</NavLink>
          <NavLink to="/rules">How it works</NavLink>
          <NavLink to="/account">Account</NavLink>
        </nav>
        <ThemeToggle />
      </header>
      <PriceTicker />
      <main id="main" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/market" element={<Market />} />
          <Route
            path="/portfolio"
            element={<Competitions view="portfolio" />}
          />
          <Route path="/competitions" element={<Competitions />} />
          <Route
            path="/competitions/:competitionId/:view"
            element={<Competitions />}
          />
          <Route
            path="/competitions/:competitionId/players/:playerId"
            element={<Competitions />}
          />
          <Route path="/rankings" element={<Competitions view="rankings" />} />
          <Route path="/rules" element={<Rules />} />
          <Route path="/account" element={<Account />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/terms" element={<Terms />} />
          <Route
            path="/admin/:competitionId/:section"
            element={<AdminPage />}
          />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
      <footer className="site-footer">
        <span>FPM / Fantasy Player Market</span>
        <nav className="footer-links" aria-label="Legal">
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
        </nav>
        <span>Virtual money. Season-long competition.</span>
      </footer>
    </div>
  );
}

function Overview() {
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">
            <span className="status-dot" /> A different way to follow football
          </p>
          <h1>
            Your read on the game.
            <br />
            <em>Your portfolio.</em>
          </h1>
          <p className="hero-description">
            Buy virtual shares in NFL players. Follow their performance, make
            your next move and see where your portfolio finishes at the end of
            the season.
          </p>
          <div className="hero-actions">
            <Link className="button button-light" to="/market">
              Explore the market <span aria-hidden="true">&rarr;</span>
            </Link>
            <Link className="text-link" to="/rules">
              Read the rules
            </Link>
          </div>
          <p className="hero-note">
            Free to play. No wagering or real-money payouts.
          </p>
        </div>
        <div className="season-card">
          <p className="eyebrow">Your starting position</p>
          <p className="starting-cash">
            $10,000<span>virtual cash while the market is new</span>
          </p>
          <div className="field-art" aria-hidden="true">
            <span>QB</span>
            <span>WR</span>
            <span>RB</span>
            <span>TE</span>
          </div>
          <div className="season-card-bottom">
            <span>
              One portfolio.
              <br />
              Every week counts.
            </span>
            <span className="outline-pill">NFL</span>
          </div>
        </div>
      </section>
      <section className="overview-section" aria-labelledby="season-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">The season ahead</p>
            <h2 id="season-heading">Build your football thesis.</h2>
          </div>
          <Link className="button button-light" to="/account">
            Join a competition
          </Link>
        </div>
        <div className="feature-grid">
          <article>
            <span className="step-number">01 / Research</span>
            <h3>Find your players</h3>
            <p>
              Explore quarterbacks, running backs, receivers and tight ends. Use
              their recent performance to inform your picks.
            </p>
          </article>
          <article>
            <span className="step-number">02 / Trade</span>
            <h3>Build a portfolio</h3>
            <p>
              Buy and sell at posted prices while the market is open. Each
              player locks when his team's first game of the week starts.
            </p>
          </article>
          <article>
            <span className="step-number">03 / Follow</span>
            <h3>Watch the weekly results</h3>
            <p>
              Prices update after the week's games are settled. Your holdings
              carry forward as you compete for the season's best return.
            </p>
          </article>
        </div>
      </section>
    </>
  );
}

function Market() {
  const [players, setPlayers] = useState<DemoPlayer[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void fetchDemoMarket(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setPlayers(data?.players ?? null);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError(
            'The market could not be loaded. Refresh the page to try again.',
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);
  return (
    <section className="page-section">
      <p className="eyebrow">Player exchange</p>
      <h1>The market</h1>
      <p className="page-intro">
        Research players and follow their weekly prices.
      </p>
      <Competitions compact view="market" />
      <DataFreshness />
      {loading && <p role="status">Loading market...</p>}
      {error && <p role="alert">{error}</p>}
      {!loading &&
        !error &&
        (players ? (
          <div className="market-panel">
            <div className="panel-note">
              <span className="status-pill">Sample market</span>
              <p>
                Fictional players and prices for this preview. Trading is
                unavailable.
              </p>
            </div>
            <div className="table-scroll">
              <table>
                <caption className="sr-only">
                  Sample player prices in virtual dollars
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Player</th>
                    <th scope="col">Position</th>
                    <th scope="col" className="number">
                      Share price
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {players.map((player) => (
                    <tr key={player.id}>
                      <th scope="row">{player.name}</th>
                      <td>
                        <span className="position-tag">{player.position}</span>
                      </td>
                      <td className="number">
                        {dollars.format(player.priceCents / 100)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <EmptyState
            title="The next market is taking shape."
            description="Player prices will appear when a competition opens."
          />
        ))}
    </section>
  );
}

function Rules() {
  return (
    <section className="page-section rules-page">
      <p className="eyebrow">Before the first trade</p>
      <h1>How it works</h1>
      <p className="page-intro">
        A season-long NFL competition, played with virtual money.
      </p>
      <div className="rules-grid">
        <article>
          <h2>Your starting cash</h2>
          <p>
            Until 50 players have made a trade, everyone starts with $10,000.
            After that, a new player starts with the 25th-percentile portfolio
            value of players who have traded, so late joiners start below the
            middle of the field.
          </p>
          <p>
            Buy whole shares in eligible NFL players. You can hold up to 50
            shares in one player, with a 20% portfolio concentration limit at
            purchase.
          </p>
        </article>
        <article>
          <h2>Trade before kickoff</h2>
          <p>
            Each player locks at his team's first game of the week. You can keep
            trading players whose games are still to come, and place orders for
            locked players that fill after the week settles.
          </p>
        </article>
        <article>
          <h2>Prices change weekly</h2>
          <p>
            Recent half-PPR performance and net market demand determine the next
            price. Prices never fall below $5, and they move at most 15% a week.
          </p>
        </article>
        <article>
          <h2>Keep your season portfolio</h2>
          <p>
            Weekly rankings measure your progress. Your cash and shares carry
            forward each week; the highest final portfolio value wins.
          </p>
        </article>
      </div>
      <p className="rules-note">
        These are the default rules. Your competition's rules page shows its
        current scoring and pricing settings. Purchases must stay within both
        the share and concentration limits, including shares already held. Sales
        can reduce a position that has grown above the concentration limit.
        Short selling, borrowing and transaction fees are unavailable.
      </p>
      <PriceCalculator />
    </section>
  );
}

function EmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="empty-state">
      <span className="empty-symbol" aria-hidden="true">
        F
      </span>
      <h2>{title}</h2>
      <p>{description}</p>
    </div>
  );
}

function NotFound() {
  return (
    <section className="page-section">
      <p className="eyebrow">Page not found</p>
      <h1>That page isn't here.</h1>
      <p className="page-intro">Return to the overview to continue.</p>
      <Link className="button button-dark" to="/">
        Back to overview
      </Link>
    </section>
  );
}
