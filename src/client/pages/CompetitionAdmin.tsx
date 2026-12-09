import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, dollars } from '../api/request';
import { seasonLabel, sportOf } from '../api/participant';

/** Percent text such as "25" or "12.5" to basis points, or null if invalid. */
function basisPoints(text: string) {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text.trim())) return null;
  const bp = Math.round(Number(text) * 100);
  return bp >= 1 && bp <= 10000 ? bp : null;
}
function wholeNumber(text: string) {
  return /^\d{1,6}$/.test(text.trim()) && Number(text) >= 1
    ? Number(text)
    : null;
}
const percent = (bp: number) => `${bp / 100}%`;

/** Starting-cash fields shared by creation and settings (D18). */
function StartingCashFields({
  prefix,
  percentile,
  population,
  onPercentile,
  onPopulation,
}: {
  prefix: string;
  percentile: string;
  population: string;
  onPercentile: (value: string) => void;
  onPopulation: (value: string) => void;
}) {
  return (
    <>
      <label htmlFor={`${prefix}-percentile`}>
        Starting-cash percentile (%)
      </label>
      <input
        id={`${prefix}-percentile`}
        inputMode="decimal"
        value={percentile}
        onChange={(event) => onPercentile(event.target.value)}
      />
      <label htmlFor={`${prefix}-population`}>
        Traders needed before the percentile applies
      </label>
      <input
        id={`${prefix}-population`}
        inputMode="numeric"
        value={population}
        onChange={(event) => onPopulation(event.target.value)}
      />
    </>
  );
}

/**
 * Creates a draft competition for one league and season (D27, D33). Pricing
 * and trading limits use the published defaults and scoring the league's;
 * D05 and D15 must be accepted before administrators can change them.
 */
export function CreateCompetition({
  csrf,
  onCreated,
}: {
  csrf: string;
  onCreated: (id: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [league, setLeague] = useState<'NFL' | 'NCAAM'>('NFL');
  const [season, setSeason] = useState(String(new Date().getFullYear()));
  const [percentile, setPercentile] = useState('25');
  const [population, setPopulation] = useState('50');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const bp = basisPoints(percentile),
    minimum = wholeNumber(population),
    year = /^\d{4}$/.test(season) ? Number(season) : null;
  const valid =
    name.trim().length >= 3 &&
    bp !== null &&
    minimum !== null &&
    year !== null &&
    year >= 2000 &&
    year <= 2100;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    void api<{ id: string }>(
      '/api/admin/competitions',
      undefined,
      {
        name: name.trim(),
        description: description.trim(),
        league,
        season: year,
        startsAt: Date.now(),
        percentileBp: bp,
        minimumPopulation: minimum,
      },
      csrf,
    )
      .then(async (result) => {
        setName('');
        setDescription('');
        await onCreated(result.id);
      })
      .catch((error) => setError((error as Error).message))
      .finally(() => setBusy(false));
  };
  return (
    <form
      className="account-card"
      aria-labelledby="create-competition-title"
      onSubmit={submit}
    >
      <h2 id="create-competition-title">New competition</h2>
      <p>
        Creates the draft competition for one league and season. Each season has
        one competition. An NFL competition ends after week 18; a men's college
        basketball competition ends after the last regular-season week of its
        stored schedule, which must be uploaded first. Prices, scoring and
        trading limits use the standard rules for the league. Members who join
        before enough traders are counted start with $10,000.
      </p>
      {error && <p role="alert">{error}</p>}
      <label htmlFor="competition-name">Name</label>
      <input
        id="competition-name"
        value={name}
        maxLength={80}
        onChange={(event) => setName(event.target.value)}
      />
      <label htmlFor="competition-description">Description</label>
      <input
        id="competition-description"
        value={description}
        maxLength={500}
        onChange={(event) => setDescription(event.target.value)}
      />
      <label htmlFor="competition-league">League</label>
      <select
        id="competition-league"
        value={league}
        onChange={(event) =>
          setLeague(event.target.value === 'NCAAM' ? 'NCAAM' : 'NFL')
        }
      >
        <option value="NFL">NFL</option>
        <option value="NCAAM">Men's college basketball</option>
      </select>
      <label htmlFor="competition-season">
        {league === 'NFL'
          ? 'First NFL season'
          : 'Season, by the year it ends (2027 is 2026-27)'}
      </label>
      <input
        id="competition-season"
        inputMode="numeric"
        value={season}
        maxLength={4}
        onChange={(event) => setSeason(event.target.value)}
      />
      <StartingCashFields
        prefix="create"
        percentile={percentile}
        population={population}
        onPercentile={setPercentile}
        onPopulation={setPopulation}
      />
      <button className="button button-dark" disabled={busy || !valid}>
        Create draft competition
      </button>
    </form>
  );
}

interface SettingsVersion {
  version: number;
  createdAt: number;
  fallbackCents: number;
  percentileBp: number;
  minimumPopulation: number;
  formulaVersion: string;
  basePriceCents: number;
  minimumPriceCents: number;
  /** Null is no maximum (D34). */
  maximumPriceCents: number | null;
  maximumWeeklyChange: number;
  maximumShares: number;
  maximumConcentration: number;
}
interface SettingsResponse {
  competition: {
    name: string;
    status: string;
    season: number;
    activeVersion: number;
    initialized: boolean;
    poolSize: number;
    quoteMethod: 'PERCENTILE' | 'FALLBACK' | null;
    quoteCents: number | null;
  };
  versions: SettingsVersion[];
}

/** Active settings, starting-cash edits and version history. */
export function CompetitionSettings({
  competitionId,
  csrf,
}: {
  competitionId: string;
  csrf: string;
}) {
  const url = `/api/admin/competitions/${encodeURIComponent(competitionId)}/settings`;
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [percentile, setPercentile] = useState('');
  const [population, setPopulation] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await api<SettingsResponse>(url, signal);
      if (signal?.aborted) return;
      const active = result.versions.find(
        (v) => v.version === result.competition.activeVersion,
      );
      setData(result);
      if (active) {
        setPercentile(String(active.percentileBp / 100));
        setPopulation(String(active.minimumPopulation));
      }
    },
    [url],
  );
  useEffect(() => {
    const controller = new AbortController();
    // load updates state only after the awaited API response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [load]);
  const active = data?.versions.find(
    (v) => v.version === data.competition.activeVersion,
  );
  const bp = basisPoints(percentile),
    minimum = wholeNumber(population);
  const changed =
    active &&
    bp !== null &&
    minimum !== null &&
    (bp !== active.percentileBp || minimum !== active.minimumPopulation);
  const save = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    void api<{ version: number }>(
      url,
      undefined,
      {
        expectedVersion: data!.competition.activeVersion,
        percentileBp: bp,
        minimumPopulation: minimum,
        reason: reason.trim(),
      },
      csrf,
    )
      .then(async (result) => {
        setReason('');
        setNotice(
          `Settings version ${result.version} is active. New members are quoted from it now.`,
        );
        await load();
      })
      .catch((error) => setError((error as Error).message))
      .finally(() => setBusy(false));
  };
  return (
    <section className="account-card" aria-labelledby="settings-title">
      <h2 id="settings-title">Competition settings</h2>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p role="status">Loading settings...</p>}
      {data && active && (
        <>
          <p>
            {data.competition.name} / {data.competition.season} /{' '}
            {data.competition.status.toLowerCase()} / settings version{' '}
            {active.version}
          </p>
          <p>
            A new member joining now would start with{' '}
            {data.competition.quoteCents === null
              ? 'no available quote'
              : `${dollars(data.competition.quoteCents)} (${
                  data.competition.quoteMethod === 'PERCENTILE'
                    ? `${percent(active.percentileBp)} of trading members`
                    : `the ${dollars(active.fallbackCents)} fallback`
                })`}
            .
          </p>
          <h3>Starting cash</h3>
          <form className="account-card-form" onSubmit={save}>
            <p>
              New members start at this percentile of the portfolio values of
              members who have traded, once at least the minimum number have
              traded. Existing members are not changed.
            </p>
            <StartingCashFields
              prefix="settings"
              percentile={percentile}
              population={population}
              onPercentile={setPercentile}
              onPopulation={setPopulation}
            />
            <label htmlFor="settings-reason">Reason for change</label>
            <input
              id="settings-reason"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
            />
            <button
              className="button button-dark"
              disabled={
                busy ||
                !changed ||
                !reason.trim() ||
                !['DRAFT', 'ACTIVE'].includes(data.competition.status)
              }
            >
              Save as version {active.version + 1}
            </button>
          </form>
          <h3>Pricing and trading rules</h3>
          <p>
            These follow the standard rules and cannot be edited here.{' '}
            {active.maximumPriceCents === null
              ? `Minimum price ${dollars(active.minimumPriceCents)} with no maximum`
              : `Price range ${dollars(active.minimumPriceCents)} to ${dollars(active.maximumPriceCents)}`}
            , weekly change up to {Math.round(active.maximumWeeklyChange * 100)}
            %, at most {active.maximumShares} shares per player, and no position
            above {Math.round(active.maximumConcentration * 100)}% of a
            portfolio. Formula {active.formulaVersion}.
          </p>
          <h3>Version history</h3>
          <ul className="account-list" aria-label="Settings versions">
            {data.versions.map((v) => (
              <li key={v.version}>
                <p>
                  Version {v.version}
                  {v.version === active.version ? ' (active)' : ''} /{' '}
                  {percent(v.percentileBp)} after {v.minimumPopulation} traders
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

interface PoolPlayer {
  playerId: string;
  name: string;
  position: string;
  team: string | null;
  released?: number;
}

interface EligiblePlayers {
  league?: string;
  historySeason: number;
  missingWeeks: number[];
  candidates: (PoolPlayer & { games: number })[];
}

const positionCounts = (players: PoolPlayer[], league?: string) =>
  sportOf(league)
    .positions.map(
      (position) =>
        `${players.filter((p) => p.position === position).length} ${position}`,
    )
    .join(', ');

/**
 * Draft player pool. Initialization freezes it (D10). D23 fills an NFL pool
 * with everyone who played last season; D33 item 5 fills a basketball pool
 * with this season's regulars.
 */
export function DraftPool({
  competitionId,
  csrf,
  onChange,
  league,
}: {
  competitionId: string;
  league?: string;
  csrf: string;
  onChange: () => void;
}) {
  const base = `/api/admin/competitions/${encodeURIComponent(competitionId)}`;
  const sport = sportOf(league);
  const [pool, setPool] = useState<PoolPlayer[]>([]);
  const [eligible, setEligible] = useState<EligiblePlayers | null>(null);
  const [search, setSearch] = useState('');
  const [candidates, setCandidates] = useState<PoolPlayer[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const [result, fill] = await Promise.all([
        api<{ pool: PoolPlayer[] }>(`${base}/market/initialization`, signal),
        api<EligiblePlayers>(`${base}/pool/eligible`, signal),
      ]);
      if (signal?.aborted) return;
      setPool(result.pool);
      setEligible(fill);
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
  }, [load]);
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
  const fill = () =>
    act(async () => {
      const result = await api<{ added: number; poolSize: number }>(
        `${base}/pool/fill`,
        undefined,
        {},
        csrf,
      );
      setNotice(
        `Added ${result.added} players. The pool has ${result.poolSize}.`,
      );
      await load();
      onChange();
    });
  const removeReleased = () =>
    act(async () => {
      const result = await api<{ removed: number; poolSize: number }>(
        `${base}/pool/remove-released`,
        undefined,
        {},
        csrf,
      );
      setNotice(
        `Removed ${result.removed} released players. The pool has ${result.poolSize}.`,
      );
      await load();
      onChange();
    });
  const released = pool.filter((p) => p.released === 1);
  const find = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => {
      const result = await api<{ candidates: PoolPlayer[] }>(
        `${base}/market/players?search=${encodeURIComponent(search.trim())}`,
      );
      setCandidates(result.candidates);
    });
  };
  const change = (action: 'add' | 'remove', players: PoolPlayer[]) =>
    act(async () => {
      await api(
        `${base}/pool/${action}`,
        undefined,
        { playerIds: players.map((p) => p.playerId) },
        csrf,
      );
      const ids = new Set(players.map((p) => p.playerId));
      setCandidates((list) =>
        action === 'add'
          ? (list?.filter((p) => !ids.has(p.playerId)) ?? null)
          : list,
      );
      await load();
      onChange();
    });
  return (
    <section className="account-card" aria-labelledby="pool-title">
      <h2 id="pool-title">Player pool</h2>
      <p>
        Choose the {sport.positions.join(', ')} players this market opens with.
        Initialization freezes the pool; later players join through player
        additions.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {released.length > 0 && (
        <>
          <h3>Released players</h3>
          <p>
            {released.length} players in the pool are now released (
            {positionCounts(released, league)}). Nobody can buy them, so they
            would never trade.
          </p>
          <button
            className="button button-dark"
            disabled={busy}
            onClick={() => void removeReleased()}
          >
            Remove {released.length} released players
          </button>
        </>
      )}
      {eligible && (
        <>
          <h3>
            {sport.pool.season === 'CURRENT'
              ? `Regulars in ${seasonLabel(league, eligible.historySeason)}`
              : `Everyone who played in ${eligible.historySeason}`}
          </h3>
          {eligible.missingWeeks.length > 0 ? (
            <p>
              Import every week of the{' '}
              {seasonLabel(league, eligible.historySeason)} season so far to
              fill the pool automatically. Missing weeks:{' '}
              {eligible.missingWeeks.join(', ')}.
            </p>
          ) : eligible.candidates.length === 0 ? (
            <p>
              {sport.pool.season === 'CURRENT'
                ? 'Every eligible player is in the pool.'
                : `Everyone who played in ${eligible.historySeason} is in the pool.`}
            </p>
          ) : (
            <>
              <p>
                {sport.pool.season === 'CURRENT'
                  ? `${eligible.candidates.length} players outside the pool have played at least ${sport.pool.minGames} regular-season games this season and averaged ${sport.pool.minAverageMinutes} or more minutes in them`
                  : `${eligible.candidates.length} players outside the pool played at least one ${eligible.historySeason} regular-season game`}{' '}
                ({positionCounts(eligible.candidates, league)}).
                {sport.pool.season === 'PREVIOUS' &&
                  ' Players who retired stay listed until an import marks them released, so review the pool afterward.'}
              </p>
              <button
                className="button button-dark"
                disabled={busy}
                onClick={() => void fill()}
              >
                Add {eligible.candidates.length} players
              </button>
            </>
          )}
        </>
      )}
      <form className="account-card-form" onSubmit={find}>
        <label htmlFor="pool-search">Search imported players</label>
        <input
          id="pool-search"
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
      {candidates &&
        (candidates.length === 0 ? (
          <p>No eligible players outside the pool match that search.</p>
        ) : (
          <>
            <button
              disabled={busy}
              onClick={() => void change('add', candidates)}
            >
              Add all {candidates.length} results
            </button>
            <ul className="account-list" aria-label="Pool search results">
              {candidates.map((p) => (
                <li key={p.playerId}>
                  <p>
                    {p.name} / {p.position}
                    {p.team ? ` / ${p.team}` : ''}
                  </p>
                  <button
                    disabled={busy}
                    onClick={() => void change('add', [p])}
                  >
                    Add {p.name}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ))}
      <h3>In the pool ({pool.length})</h3>
      {pool.length === 0 ? (
        <p>No players yet.</p>
      ) : (
        <ul className="account-list" aria-label="Pool players">
          {pool.map((p) => (
            <li key={p.playerId}>
              <p>
                {p.name} / {p.position}
                {p.team ? ` / ${p.team}` : ''}
              </p>
              <button
                disabled={busy}
                onClick={() => void change('remove', [p])}
              >
                Remove {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
