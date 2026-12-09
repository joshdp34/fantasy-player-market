import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/request';
import { InitializationAdmin, SettlementAdmin } from './SettlementAdmin';
import { DraftPool } from './CompetitionAdmin';

interface Overview {
  competition: {
    status: string;
    league?: string;
    finalWeek?: number;
    continuous: boolean;
    season: number;
    initialized: boolean;
  };
  period: {
    id: string;
    season: number;
    week: number;
    status: string;
    closesAt: number;
  } | null;
  offseason: boolean;
  canAddPlayers: boolean;
  nextSeason: {
    season: number;
    cutoff: number | null;
    scheduleRetrievedAt: number | null;
    ready: boolean;
    code: string | null;
    message: string | null;
  } | null;
}
interface Addition {
  playerId: string;
  name: string;
  position: string;
  team: string | null;
  status: 'PENDING' | 'ENTERED';
  entrySeason: number | null;
  entryWeek: number | null;
  reason: string;
}
interface Candidate {
  playerId: string;
  name: string;
  position: string;
  team: string | null;
}
interface Proposal extends Candidate {
  games: number;
  lastWeek: number;
  averageMinutes?: number | null;
}

const chicago = (value: number) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Chicago',
    timeZoneName: 'short',
  }).format(value);

/**
 * Administrator controls for a selected competition's market: opening the
 * next season (D17) and requesting player additions (D21). The server checks
 * every condition again; these screens only explain the current state.
 */
export function MarketAdministration({
  competitionId,
  csrf,
}: {
  competitionId: string;
  csrf: string;
}) {
  const base = `/api/admin/competitions/${encodeURIComponent(competitionId)}/market`;
  const [overview, setOverview] = useState<Overview | null>(null);
  const [additions, setAdditions] = useState<Addition[]>([]);
  const basketball = overview?.competition.league === 'NCAAM';
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [search, setSearch] = useState('');
  const [addReason, setAddReason] = useState('');
  const [seasonReason, setSeasonReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [poolVersion, setPoolVersion] = useState(0);
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const [state, players, proposed] = await Promise.all([
        api<Overview>(`${base}/overview`, signal),
        api<{ additions: Addition[] }>(`${base}/players`, signal),
        api<{ season: number; proposals: Proposal[] }>(
          `${base}/proposals`,
          signal,
        ),
      ]);
      if (signal?.aborted) return;
      setOverview(state);
      setAdditions(players.additions);
      setProposals(proposed.proposals);
    },
    [base],
  );
  useEffect(() => {
    const controller = new AbortController();
    // refresh updates state only after the awaited API responses arrive.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [refresh]);
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const find = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => {
      const result = await api<{ candidates: Candidate[] }>(
        `${base}/players?search=${encodeURIComponent(search.trim())}`,
      );
      setCandidates(result.candidates);
    });
  };
  const add = (player: Candidate, reason = addReason.trim()) =>
    act(async () => {
      await api(
        `${base}/players`,
        undefined,
        { playerId: player.playerId, reason },
        csrf,
      );
      setNotice(
        `${player.name} will enter at the next published settlement at the ${player.position} median price.`,
      );
      setCandidates(
        (list) => list?.filter((c) => c.playerId !== player.playerId) ?? null,
      );
      setAddReason('');
      await refresh();
    });
  const next = overview?.nextSeason;
  const openSeason = () =>
    act(async () => {
      const result = await api<{ season: number; status: string }>(
        `${base}/next-season`,
        undefined,
        { season: next!.season, reason: seasonReason.trim() },
        csrf,
      );
      setConfirming(false);
      setSeasonReason('');
      setNotice(`The ${result.season} season is open for week 1 trading.`);
      await refresh();
    });
  return (
    <>
      {overview &&
        (overview.competition.initialized ? (
          <SettlementAdmin
            competitionId={competitionId}
            csrf={csrf}
            onPublished={() => refresh()}
          />
        ) : (
          <>
            {overview.competition.status === 'DRAFT' && (
              <DraftPool
                league={overview.competition.league}
                competitionId={competitionId}
                csrf={csrf}
                onChange={() => setPoolVersion((v) => v + 1)}
              />
            )}
            <InitializationAdmin
              key={poolVersion}
              competitionId={competitionId}
              csrf={csrf}
              onPublished={() => refresh()}
            />
          </>
        ))}
      <section className="account-card" aria-labelledby="market-admin-title">
        <h2 id="market-admin-title">Market administration</h2>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {!overview && !error && <p role="status">Loading market state...</p>}
        {overview && (
          <>
            <h3>Season</h3>
            <p>
              {overview.period
                ? `${overview.period.season} week ${overview.period.week} / ${
                    overview.offseason
                      ? 'offseason'
                      : overview.period.status.toLowerCase()
                  }`
                : 'The market has not been initialized.'}
            </p>
            {!overview.competition.continuous ? (
              <p>
                This competition ends after week{' '}
                {overview.competition.finalWeek ?? 18}.
              </p>
            ) : !overview.offseason ? (
              <p>
                The next season can open after the week-18 settlement is
                published.
              </p>
            ) : (
              next && (
                <>
                  {next.cutoff !== null && (
                    <p>
                      Week 1 of {next.season} locks at {chicago(next.cutoff)}.
                    </p>
                  )}
                  {!next.ready && <p>{next.message}</p>}
                  <p>
                    Opening the season carries every member's cash and holdings
                    into week 1 at the week-18 prices. It cannot be undone.
                  </p>
                  <label htmlFor="season-reason">Reason for opening</label>
                  <input
                    id="season-reason"
                    value={seasonReason}
                    maxLength={1000}
                    onChange={(event) => setSeasonReason(event.target.value)}
                  />
                  {confirming ? (
                    <div className="account-actions">
                      <button
                        className="button button-dark"
                        disabled={busy || !next.ready || !seasonReason.trim()}
                        onClick={() => void openSeason()}
                      >
                        Confirm opening {next.season}
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => setConfirming(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      className="button button-dark"
                      disabled={busy || !next.ready || !seasonReason.trim()}
                      onClick={() => setConfirming(true)}
                    >
                      Open the {next.season} season
                    </button>
                  )}
                </>
              )
            )}
            <h3>Player additions</h3>
            <p>
              Added players enter at the next published settlement at the median
              price for their position, and trade from the following week.
            </p>
            {!overview.canAddPlayers ? (
              <p>Players can be added after the market is initialized.</p>
            ) : (
              <>
                <h3>Proposed additions</h3>
                {proposals.length === 0 ? (
                  <p>
                    {basketball
                      ? 'Every player who meets the pool threshold is in the market.'
                      : `Everyone who has played in ${overview.competition.season} is in the market.`}
                  </p>
                ) : (
                  <>
                    <p>
                      {basketball
                        ? 'These players have reached the pool threshold this season but are not in the market.'
                        : `These players have played in ${overview.competition.season} but are not in the market.`}{' '}
                      Nothing is added until you add a player.
                    </p>
                    <ul
                      className="account-list"
                      aria-label="Proposed additions"
                    >
                      {proposals.map((player) => (
                        <li key={player.playerId}>
                          <p>
                            {player.name} / {player.position}
                            {player.team ? ` / ${player.team}` : ''} /{' '}
                            {player.games}{' '}
                            {player.games === 1 ? 'game' : 'games'}
                            {basketball && player.averageMinutes != null
                              ? ` averaging ${player.averageMinutes.toFixed(1)} minutes`
                              : ''}
                            , last in week {player.lastWeek}
                          </p>
                          <button
                            disabled={busy}
                            onClick={() =>
                              void add(
                                player,
                                basketball
                                  ? `Proposed under D33 item 5: ${player.games} games averaging ${(player.averageMinutes ?? 0).toFixed(1)} minutes this season, most recently week ${player.lastWeek}.`
                                  : `Proposed under D23: played ${player.games} ${overview.competition.season} ${player.games === 1 ? 'game' : 'games'}, most recently week ${player.lastWeek}.`,
                              )
                            }
                          >
                            Add {player.name}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <form className="account-card-form" onSubmit={find}>
                  <label htmlFor="player-search">Search imported players</label>
                  <input
                    id="player-search"
                    value={search}
                    maxLength={50}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                  <button
                    className="button button-dark"
                    disabled={busy || search.trim().length < 2}
                  >
                    Search
                  </button>
                </form>
                <label htmlFor="addition-reason">Reason for addition</label>
                <input
                  id="addition-reason"
                  value={addReason}
                  maxLength={1000}
                  onChange={(event) => setAddReason(event.target.value)}
                />
                {candidates &&
                  (candidates.length === 0 ? (
                    <p>No eligible players match that search.</p>
                  ) : (
                    <ul className="account-list" aria-label="Search results">
                      {candidates.map((player) => (
                        <li key={player.playerId}>
                          <p>
                            {player.name} / {player.position}
                            {player.team ? ` / ${player.team}` : ''}
                          </p>
                          <button
                            disabled={busy || !addReason.trim()}
                            onClick={() => void add(player)}
                          >
                            Add {player.name}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ))}
              </>
            )}
            <h3>Requested additions</h3>
            {additions.length === 0 ? (
              <p>No players have been added since initialization.</p>
            ) : (
              <ul className="account-list" aria-label="Requested additions">
                {additions.map((player) => (
                  <li key={player.playerId}>
                    <p>
                      {player.name} / {player.position} /{' '}
                      {player.status === 'PENDING'
                        ? 'prices at the next settlement'
                        : `entered at ${player.entrySeason} week ${player.entryWeek}`}
                    </p>
                    <p>{player.reason}</p>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
    </>
  );
}
