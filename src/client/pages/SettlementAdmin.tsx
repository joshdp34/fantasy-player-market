import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, dollars } from '../api/request';
import { seasonLabel, sportOf } from '../api/participant';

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
const signedPercent = (value: number) =>
  `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;

/** Shared busy/error/notice handling for an administrator panel. */
function usePanel() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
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
  return { busy, error, setError, notice, setNotice, act };
}

/** Reason field plus a second confirmation before an irreversible request. */
function ConfirmedAction({
  id,
  label,
  confirmLabel,
  warning,
  disabled,
  busy,
  onConfirm,
}: {
  id: string;
  label: string;
  confirmLabel: string;
  warning: string;
  disabled: boolean;
  busy: boolean;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const blocked = disabled || busy || !reason.trim();
  return (
    <>
      <p>{warning}</p>
      <label htmlFor={id}>Reason for publication</label>
      <input
        id={id}
        value={reason}
        maxLength={1000}
        onChange={(event) => setReason(event.target.value)}
      />
      {confirming ? (
        <div className="account-actions">
          <button
            className="button button-dark"
            disabled={blocked}
            onClick={() =>
              void onConfirm(reason.trim()).then(() => setConfirming(false))
            }
          >
            {confirmLabel}
          </button>
          <button disabled={busy} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button
          className="button button-dark"
          disabled={blocked}
          onClick={() => setConfirming(true)}
        >
          {label}
        </button>
      )}
    </>
  );
}

interface PoolPlayer {
  playerId: string;
  name: string;
  position: string;
  team: string | null;
}
interface InitializationInputs {
  competition: {
    status: string;
    season: number;
    startsAt: number;
    endsAt: number;
    initialized: boolean;
  };
  historySeason: number;
  league?: string;
  finalWeek?: number;
  /** Previous regular-season weeks initialization needs, or null until that
   * season's schedule is stored (NCAAM). */
  historyWeeks?: number | null;
  pool: PoolPlayer[];
  imports: {
    id: string;
    season: number;
    week: number;
    mode: string;
    retrievedAt: number;
    rowCount: number;
  }[];
  weeks: { week: number; cutoff: number; locked?: boolean }[];
  previews: {
    id: string;
    week: number;
    cutoff: number;
    playerCount: number;
  }[];
}
interface Attestation {
  playerId: string;
  reference: string;
  reason: string;
}
interface InitializationPreview {
  id: string;
  published: boolean;
  otherPublished: boolean;
  week: number;
  cutoff: number;
  expires: number;
  noHistory: Attestation[];
  positionalMedians: {
    position: string;
    performanceRating: number;
    cohortSize: number;
  }[];
  prices: {
    playerId: string;
    name: string;
    position: string;
    finalPriceCents: number;
    observations: number;
  }[];
}

/**
 * Initialization review (D10). It prepares an immutable preview from the
 * newest complete revision of each preceding-season week, then publishes the
 * reviewed preview with a reason.
 */
export function InitializationAdmin({
  competitionId,
  csrf,
  onPublished,
}: {
  competitionId: string;
  csrf: string;
  onPublished: () => Promise<void>;
}) {
  const base = `/api/admin/competitions/${encodeURIComponent(competitionId)}/market`;
  const panel = usePanel();
  const [inputs, setInputs] = useState<InitializationInputs | null>(null);
  const [week, setWeek] = useState(0);
  const [attestations, setAttestations] = useState<Attestation[]>([]);
  const [draft, setDraft] = useState<Attestation>({
    playerId: '',
    reference: '',
    reason: '',
  });
  const [preview, setPreview] = useState<InitializationPreview | null>(null);
  const { setError } = panel;
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await api<InitializationInputs>(
        `${base}/initialization`,
        signal,
      );
      if (signal?.aborted) return;
      setInputs(result);
      setWeek((current) =>
        result.weeks.some((w) => w.week === current)
          ? current
          : (result.weeks[0]?.week ?? 0),
      );
    },
    [base],
  );
  useEffect(() => {
    const controller = new AbortController();
    // load updates state only after the awaited API response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [load, setError]);
  const review = (id: string) =>
    panel.act(async () => {
      setPreview(
        await api<InitializationPreview>(
          `${base}/initialize/${encodeURIComponent(id)}`,
        ),
      );
    });
  const prepare = () =>
    panel.act(async () => {
      const result = await api<{ id: string }>(
        `${base}/initialize`,
        undefined,
        {
          week,
          historyImportIds: used.map((i) => i.id),
          noHistory: attestations,
        },
        csrf,
      );
      setPreview(
        await api<InitializationPreview>(
          `${base}/initialize/${encodeURIComponent(result.id)}`,
        ),
      );
      await load();
    });
  const publish = async (reason: string) =>
    panel.act(async () => {
      await api(
        `${base}/initialize/${encodeURIComponent(preview!.id)}/publish`,
        undefined,
        { reason },
        csrf,
      );
      panel.setNotice(
        inputs?.weeks.find((w) => w.week === preview!.week)?.locked
          ? `The market is open for week ${preview!.week}. Players whose games have started are locked, and members can order them; orders fill when week ${preview!.week} settles.`
          : `The market is open. Week ${preview!.week}'s first game is ${chicago(preview!.cutoff)}, and each player locks at his team's first game.`,
      );
      await onPublished();
    });
  const addAttestation = (event: FormEvent) => {
    event.preventDefault();
    setAttestations((list) => [
      ...list,
      {
        playerId: draft.playerId,
        reference: draft.reference.trim(),
        reason: draft.reason.trim(),
      },
    ]);
    setDraft({ playerId: '', reference: '', reason: '' });
  };
  // D24: the preceding season, plus current-season weeks before the opening week.
  const season = inputs?.competition.season ?? 0,
    previous = inputs?.historySeason ?? 0;
  const used = (inputs?.imports ?? []).filter(
    (i) => i.season === previous || (i.season === season && i.week < week),
  );
  const missing = (forSeason: number, weeks: number) =>
    Array.from({ length: weeks }, (_, i) => i + 1).filter(
      (w) => !used.some((i) => i.season === forSeason && i.week === w),
    );
  const sport = sportOf(inputs?.league),
    previousWeeks = inputs?.historyWeeks ?? (sport.league === 'NFL' ? 18 : 0);
  const missingPrevious = missing(previous, previousWeeks),
    currentWeeks = Math.max(week - 1, 0),
    missingCurrent = missing(season, currentWeeks),
    missingWeeks = [...missingPrevious, ...missingCurrent];
  const draftReady =
    draft.playerId &&
    /^https:\/\/\S+$/.test(draft.reference.trim()) &&
    draft.reason.trim();
  const name = (id: string) =>
    inputs?.pool.find((p) => p.playerId === id)?.name ?? id;
  const ready =
    inputs?.competition.status === 'DRAFT' &&
    !inputs.competition.initialized &&
    inputs.pool.length > 0 &&
    missingWeeks.length === 0 &&
    previousWeeks > 0 &&
    week > 0;
  return (
    <section className="account-card" aria-labelledby="initialization-title">
      <h2 id="initialization-title">Market initialization</h2>
      {panel.error && <p role="alert">{panel.error}</p>}
      {panel.notice && <p role="status">{panel.notice}</p>}
      {!inputs && !panel.error && (
        <p role="status">Loading initialization inputs...</p>
      )}
      {inputs && (
        <>
          <p>
            Opening prices come from each player's{' '}
            {['one', 'two', 'three', 'four', 'five'][
              sport.weights.length - 1
            ] ?? sport.weights.length}{' '}
            newest regular-season games in {seasonLabel(sport.league, previous)}
            {currentWeeks > 0
              ? ` and ${seasonLabel(sport.league, season)} weeks 1 to ${currentWeeks}`
              : ''}
            . Players without history start at their position's median rating.
          </p>
          {inputs.competition.status !== 'DRAFT' && (
            <p>Only a draft competition can be initialized.</p>
          )}
          <h3>Player pool</h3>
          <p>
            {inputs.pool.length === 0
              ? 'The competition has no eligible players yet.'
              : sport.positions
                  .map(
                    (position) =>
                      `${inputs.pool.filter((p) => p.position === position).length} ${position}`,
                  )
                  .join(' / ')}
          </p>
          <h3>History</h3>
          <p>
            {previousWeeks === 0
              ? `Upload the ${seasonLabel(sport.league, previous)} schedule so its regular-season weeks are known.`
              : `${seasonLabel(sport.league, previous)}: ${previousWeeks - missingPrevious.length} of ${previousWeeks} weeks imported.`}
            {missingPrevious.length > 0 &&
              ` Missing weeks: ${missingPrevious.join(', ')}.`}
          </p>
          {currentWeeks > 0 && (
            <p>
              {seasonLabel(sport.league, season)}:{' '}
              {currentWeeks - missingCurrent.length} of {currentWeeks} weeks
              before the opening week imported.
              {missingCurrent.length > 0 &&
                ` Missing weeks: ${missingCurrent.join(', ')}.`}
            </p>
          )}
          {used.length > 0 && (
            <p>
              The newest revision of each week is used. Latest retrieval:{' '}
              {chicago(Math.max(...used.map((i) => i.retrievedAt)))}.
            </p>
          )}
          <h3>Opening week</h3>
          {inputs.weeks.length === 0 ? (
            <p>
              Import the complete {inputs.competition.season} schedule. No week
              has a future cutoff before the competition ends.
            </p>
          ) : (
            <>
              <label htmlFor="opening-week">First trading week</label>
              <select
                id="opening-week"
                value={week}
                disabled={panel.busy}
                onChange={(event) => setWeek(Number(event.target.value))}
              >
                {inputs.weeks.map((w) => (
                  <option key={w.week} value={w.week}>
                    Week {w.week} /{' '}
                    {w.locked
                      ? `first game ${chicago(w.cutoff)}; opens with started players locked`
                      : `first game ${chicago(w.cutoff)}`}
                  </option>
                ))}
              </select>
            </>
          )}
          <h3>Players without history</h3>
          <p>
            A pool player with no games in this history needs an attestation
            with an HTTPS source. Missing records never count as no history.
          </p>
          {attestations.length > 0 && (
            <ul className="account-list" aria-label="No-history attestations">
              {attestations.map((a) => (
                <li key={a.playerId}>
                  <p>
                    {name(a.playerId)} / {a.reason}
                  </p>
                  <p>{a.reference}</p>
                  <button
                    disabled={panel.busy}
                    onClick={() =>
                      setAttestations((list) =>
                        list.filter((x) => x.playerId !== a.playerId),
                      )
                    }
                  >
                    Remove {name(a.playerId)}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form className="account-card-form" onSubmit={addAttestation}>
            <label htmlFor="attestation-player">Player</label>
            <select
              id="attestation-player"
              value={draft.playerId}
              onChange={(event) =>
                setDraft({ ...draft, playerId: event.target.value })
              }
            >
              <option value="">Choose a player</option>
              {inputs.pool
                .filter(
                  (p) => !attestations.some((a) => a.playerId === p.playerId),
                )
                .map((p) => (
                  <option key={p.playerId} value={p.playerId}>
                    {p.name} / {p.position}
                  </option>
                ))}
            </select>
            <label htmlFor="attestation-reference">Source URL</label>
            <input
              id="attestation-reference"
              type="url"
              value={draft.reference}
              maxLength={500}
              onChange={(event) =>
                setDraft({ ...draft, reference: event.target.value })
              }
            />
            <label htmlFor="attestation-reason">Reason</label>
            <input
              id="attestation-reason"
              value={draft.reason}
              maxLength={1000}
              onChange={(event) =>
                setDraft({ ...draft, reason: event.target.value })
              }
            />
            <button disabled={!draftReady}>Add attestation</button>
          </form>
          <button
            className="button button-dark"
            disabled={panel.busy || !ready}
            onClick={() => void prepare()}
          >
            Prepare opening prices
          </button>
          {inputs.previews.length > 0 && (
            <>
              <h3>Recent previews</h3>
              <ul className="account-list" aria-label="Initialization previews">
                {inputs.previews.map((p) => (
                  <li key={p.id}>
                    <p>
                      Week {p.week} / {p.playerCount} players / locks{' '}
                      {chicago(p.cutoff)}
                    </p>
                    <button
                      disabled={panel.busy}
                      onClick={() => void review(p.id)}
                    >
                      Review preview {p.id.slice(0, 8)}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {preview && (
        <div className="admin-review" aria-label="Initialization preview">
          <h3>Preview {preview.id.slice(0, 8)}</h3>
          <p>
            Week {preview.week}'s first game is {chicago(preview.cutoff)}, and
            each player locks at his team's first game. Publication must happen
            before {chicago(preview.expires)}, when the schedule check expires.
          </p>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <caption>Positional median ratings</caption>
              <thead>
                <tr>
                  <th scope="col">Position</th>
                  <th scope="col">Median rating</th>
                  <th scope="col">Players with history</th>
                </tr>
              </thead>
              <tbody>
                {preview.positionalMedians.map((m) => (
                  <tr key={m.position}>
                    <td>{m.position}</td>
                    <td>{m.performanceRating.toFixed(2)}</td>
                    <td>{m.cohortSize}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <caption>Opening prices</caption>
              <thead>
                <tr>
                  <th scope="col">Player</th>
                  <th scope="col">Position</th>
                  <th scope="col">Price</th>
                  <th scope="col">Basis</th>
                </tr>
              </thead>
              <tbody>
                {preview.prices.map((p) => (
                  <tr key={p.playerId}>
                    <td>{p.name}</td>
                    <td>{p.position}</td>
                    <td>{dollars(p.finalPriceCents)}</td>
                    <td>
                      {p.observations
                        ? `${p.observations} games`
                        : 'Position median'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.published ? (
            <p>This preview is published.</p>
          ) : preview.otherPublished ? (
            <p>Another preview has already been published.</p>
          ) : (
            <ConfirmedAction
              id="initialization-reason"
              label="Publish opening prices"
              confirmLabel={`Confirm opening week ${preview.week}`}
              warning="Publishing opens trading at these prices. It cannot be undone."
              disabled={false}
              busy={panel.busy}
              onConfirm={publish}
            />
          )}
        </div>
      )}
    </section>
  );
}

interface SettlementStatus {
  period: {
    id: string;
    season: number;
    week: number;
    status: string;
    closes_at: number;
  } | null;
  previews: {
    id: string;
    market_period_id: string;
    status: string;
    published_at: number | null;
  }[];
  jobs: { status: string; attempts: number; updated_at: number }[];
}
type ReviewPrice = {
  playerId: string;
  finalPriceCents: number;
  observations: unknown[];
} & (
  | { kind: 'MEDIAN_ENTRY'; position: string }
  | { kind?: undefined; previousPriceCents: number; percentageChange: number }
);
interface SettlementReview {
  id: string;
  status: string;
  progress: { stage: string; offset: number };
  result: {
    prices: ReviewPrice[];
    portfolios: {
      userId: string;
      totalCents: number;
      rank: number;
    }[];
    notBefore: number;
    next: { week: number; cutoff: number } | null;
    additions: string[];
    positionChanges: { playerId: string; position: string }[];
  };
  players: Record<string, string>;
  usernames: Record<string, string | null>;
}

/**
 * Weekly settlement review. Preparation runs in bounded chunks, so the screen
 * repeats the request until the preview is ready.
 */
export function SettlementAdmin({
  competitionId,
  csrf,
  onPublished,
}: {
  competitionId: string;
  csrf: string;
  onPublished: () => Promise<void>;
}) {
  const base = `/api/admin/competitions/${encodeURIComponent(competitionId)}/market`;
  const panel = usePanel();
  const [status, setStatus] = useState<SettlementStatus | null>(null);
  const [review, setReview] = useState<SettlementReview | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const show = (value: SettlementReview) => {
    setLoadedAt(Date.now());
    setReview(value);
  };
  const { setError } = panel;
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await api<SettlementStatus>(`${base}/status`, signal);
      if (!signal?.aborted) setStatus(result);
    },
    [base],
  );
  useEffect(() => {
    const controller = new AbortController();
    // load updates state only after the awaited API response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [load, setError]);
  const open = (id: string) =>
    api<SettlementReview>(`${base}/previews/${encodeURIComponent(id)}`);
  const prepare = () =>
    panel.act(async () => {
      let result: { id: string; status: string } | null = null;
      // Each request stages batches for up to about 10 seconds.
      for (let attempt = 0; attempt < 100; attempt++) {
        result = await api<{ id: string; status: string }>(
          `${base}/prepare`,
          undefined,
          { periodId: status!.period!.id },
          csrf,
        );
        if (result.status !== 'PREPARING') break;
      }
      show(await open(result!.id));
      await load();
    });
  const publish = async (reason: string) =>
    panel.act(async () => {
      await api(
        `${base}/previews/${encodeURIComponent(review!.id)}/publish`,
        undefined,
        { reason },
        csrf,
      );
      panel.setNotice(
        review!.result.next
          ? `Prices are published. Week ${review!.result.next.week} is the current market.`
          : 'Prices are published. The regular season is complete.',
      );
      show(await open(review!.id));
      await load();
      await onPublished();
    });
  const period = status?.period;
  const preparable = period && ['LOCKED', 'SETTLING'].includes(period.status);
  const name = (id: string) => review?.players[id] ?? id;
  const publishable =
    review?.status === 'READY' && loadedAt >= review.result.notBefore;
  return (
    <section className="account-card" aria-labelledby="settlement-title">
      <h2 id="settlement-title">Weekly settlement</h2>
      {panel.error && <p role="alert">{panel.error}</p>}
      {panel.notice && <p role="status">{panel.notice}</p>}
      {!status && !panel.error && (
        <p role="status">Loading settlement status...</p>
      )}
      {status && (
        <>
          <p>
            {period
              ? `Current market: ${period.season} week ${period.week} / ${period.status.toLowerCase()} / closes ${chicago(period.closes_at)}`
              : 'No market period is open.'}
          </p>
          {preparable ? (
            <button
              className="button button-dark"
              disabled={panel.busy}
              onClick={() => void prepare()}
            >
              Prepare week {period.week} settlement
            </button>
          ) : (
            <p>A week can be prepared after its last game closes the market.</p>
          )}
          <p>
            The market job prepares and publishes a week on its own once its
            import is complete and its publication time has come (D36).
            Preparing and publishing here does the same sooner.
          </p>
          {status.jobs[0] && (
            <p>
              Scheduled processing: {status.jobs[0].status.toLowerCase()} after{' '}
              {status.jobs[0].attempts} attempts, last at{' '}
              {chicago(status.jobs[0].updated_at)}.
            </p>
          )}
          {status.previews.length > 0 && (
            <>
              <h3>Recent previews</h3>
              <ul className="account-list" aria-label="Settlement previews">
                {status.previews.map((p) => (
                  <li key={p.id}>
                    <p>
                      {p.market_period_id} / {p.status.toLowerCase()}
                      {p.published_at
                        ? ` / published ${chicago(p.published_at)}`
                        : ''}
                    </p>
                    <button
                      disabled={panel.busy}
                      onClick={() =>
                        void panel.act(async () => show(await open(p.id)))
                      }
                    >
                      Review preview {p.id.slice(0, 8)}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {review && (
        <div className="admin-review" aria-label="Settlement preview">
          <h3>
            Preview {review.id.slice(0, 8)} / {review.status.toLowerCase()}
          </h3>
          {review.status === 'PREPARING' && (
            <p>
              Preparation stopped at {review.progress.stage.toLowerCase()}{' '}
              {review.progress.offset}. Prepare again to continue.
            </p>
          )}
          <p>
            Publication opens {chicago(review.result.notBefore)}.{' '}
            {review.result.next
              ? `Week ${review.result.next.week} would open at once. Its first game is ${chicago(review.result.next.cutoff)}, and each player locks at his team's first game.`
              : 'This is the last regular-season week. Publishing ends the regular season.'}
          </p>
          {review.result.additions.length > 0 && (
            <p>
              Entering at their position median:{' '}
              {review.result.additions.map(name).join(', ')}.
            </p>
          )}
          {review.result.positionChanges.length > 0 && (
            <p>
              Position changes:{' '}
              {review.result.positionChanges
                .map((c) => `${name(c.playerId)} to ${c.position}`)
                .join(', ')}
              .
            </p>
          )}
          <div className="admin-table-wrap">
            <table className="admin-table">
              <caption>Prices</caption>
              <thead>
                <tr>
                  <th scope="col">Player</th>
                  <th scope="col">Previous</th>
                  <th scope="col">New</th>
                  <th scope="col">Change</th>
                </tr>
              </thead>
              <tbody>
                {review.result.prices.map((p) => (
                  <tr key={p.playerId}>
                    <td>{name(p.playerId)}</td>
                    <td>
                      {p.kind === 'MEDIAN_ENTRY'
                        ? 'New'
                        : dollars(p.previousPriceCents)}
                    </td>
                    <td>{dollars(p.finalPriceCents)}</td>
                    <td>
                      {p.kind === 'MEDIAN_ENTRY'
                        ? `${p.position} median`
                        : signedPercent(p.percentageChange)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <caption>
                Standings ({review.result.portfolios.length} members)
              </caption>
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Member</th>
                  <th scope="col">Value</th>
                </tr>
              </thead>
              <tbody>
                {review.result.portfolios.slice(0, 10).map((m) => (
                  <tr key={m.userId}>
                    <td>{m.rank}</td>
                    <td>{review.usernames[m.userId] ?? 'Unnamed member'}</td>
                    <td>{dollars(m.totalCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {review.status === 'PUBLISHED' ? (
            <p>This preview is published.</p>
          ) : review.status === 'READY' ? (
            <>
              {!publishable && (
                <p>
                  Publication is not open yet. Review now and publish after{' '}
                  {chicago(review.result.notBefore)}.
                </p>
              )}
              <ConfirmedAction
                id="settlement-reason"
                label="Publish settlement"
                confirmLabel="Confirm publication"
                warning="Publishing makes these prices and standings permanent and opens the next market. It cannot be undone."
                disabled={!publishable}
                busy={panel.busy}
                onConfirm={publish}
              />
            </>
          ) : null}
        </div>
      )}
    </section>
  );
}
