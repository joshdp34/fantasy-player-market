import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AdminLinks } from './AdminPages';
import { Link, useNavigate } from 'react-router-dom';
import { Turnstile } from '../components/Turnstile';
import { usernameSchema } from '../../shared/schemas';
import { api, dollars } from '../api/request';
import { CompetitionSettings, CreateCompetition } from './CompetitionAdmin';

interface AccountSession {
  user: {
    id: string;
    email: string;
    name: string;
    username: string | null;
    role: 'user' | 'admin';
  } | null;
  csrfToken: string | null;
  expiresAt: number | null;
}
interface AuthConfig {
  enabled: boolean;
  provider: string;
  turnstileSiteKey: string | null;
}
interface Membership {
  id: string;
  name: string;
  season: number;
  status: string;
  cash_balance_cents: number;
  joined_at: number;
}
interface OpenCompetition {
  id: string;
  name: string;
  league: string;
  season: number;
  starting_cash_cents: number | null;
  member_status: string | null;
}
interface Competition {
  id: string;
  name: string;
  season: number;
  status: string;
  enrollment_enabled: number;
}
export function Account() {
  const navigate = useNavigate();
  const [session, setSession] = useState<AccountSession | null>(null);
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [open, setOpen] = useState<OpenCompetition[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [resetKey, setResetKey] = useState(0);
  const [username, setUsername] = useState('');
  const load = useCallback(async (signal?: AbortSignal) => {
    const [me, settings] = await Promise.all([
      api<AccountSession>('/api/auth/me', signal),
      api<AuthConfig>('/api/auth/config', signal),
    ]);
    if (signal?.aborted) return;
    setSession(me);
    setConfig(settings);
    if (me.user) {
      const [result, available] = await Promise.all([
        api<{ memberships: Membership[] }>('/api/competitions', signal),
        api<{ competitions: OpenCompetition[] }>(
          '/api/competitions/open',
          signal,
        ),
      ]);
      if (!signal?.aborted) {
        setMemberships(result.memberships);
        setOpen(available.competitions);
        setUsername(me.user.username ?? '');
      }
    } else {
      setMemberships([]);
      setOpen([]);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    // load updates state only after the awaited API responses arrive.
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
      setResetKey((value) => value + 1);
    }
  }
  const login = () =>
    act(async () => {
      const result = await api<{ authorizationUrl: string }>(
        '/api/auth/google/start',
        undefined,
        { turnstileToken: token },
      );
      window.location.assign(result.authorizationUrl);
    });
  const saveUsername = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => {
      const first = !session?.user?.username;
      const result = await api<{ username: string; enrolled?: string[] }>(
        '/api/auth/username',
        undefined,
        { username: username.trim() },
        session?.csrfToken,
      );
      // D30: a new account has joined the active competitions; show them.
      if (first) {
        navigate('/competitions');
        return;
      }
      setNotice(`Your public username is ${result.username}.`);
      await load();
    });
  };
  const join = (competition: OpenCompetition) =>
    act(async () => {
      const result = await api<{ status: string; startingCashCents: number }>(
        '/api/competitions/join',
        undefined,
        { competitionId: competition.id, turnstileToken: token },
        session?.csrfToken,
      );
      setNotice(
        `You joined ${competition.name} with ${dollars(result.startingCashCents)}.`,
      );
      await load();
    });
  return (
    <section className="page-section account-page">
      <p className="eyebrow">Your account</p>
      <h1>Join the competition</h1>
      {error && (
        <p className="form-message" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="form-message" role="status">
          {notice}
        </p>
      )}
      {!session && !error && <p role="status">Loading your account...</p>}
      {session && !session.user && (
        <div className="account-card">
          <h2>Sign in to get started</h2>
          <p>
            Use your Google account, choose a public username, then join an open
            competition.
          </p>
          {new URLSearchParams(window.location.search).get('login') ===
            'failed' && (
            <p role="alert">
              Sign-in could not be completed. Please try again.
            </p>
          )}
          {config?.enabled && config.turnstileSiteKey ? (
            <>
              <Turnstile
                siteKey={config.turnstileSiteKey}
                action="login"
                onToken={setToken}
                resetKey={resetKey}
              />
              <button
                className="button button-dark"
                disabled={busy || !token}
                onClick={() => void login()}
              >
                Continue with Google
              </button>
            </>
          ) : (
            <p>Sign-in will be available when account setup is complete.</p>
          )}
        </div>
      )}
      {session?.user && (
        <>
          <div className="account-card account-heading">
            <div>
              <h2>{session.user.name}</h2>
              <p>{session.user.email}</p>
            </div>
            <button
              className="button button-dark"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api(
                    '/api/auth/logout',
                    undefined,
                    {},
                    session.csrfToken,
                  );
                  await load();
                })
              }
            >
              Sign out
            </button>
          </div>
          <form className="account-card" onSubmit={saveUsername}>
            <h2>Public username</h2>
            <p>
              Rankings show this name instead of your Google name. Use 3 to 20
              letters, numbers or underscores, starting with a letter.
            </p>
            <label htmlFor="username">Username</label>
            <input
              id="username"
              name="username"
              autoComplete="nickname"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              pattern="[A-Za-z][A-Za-z0-9_]{2,19}"
              maxLength={20}
              required
            />
            <button
              className="button button-dark"
              disabled={
                busy ||
                !usernameSchema.safeParse(username).success ||
                username.trim() === session.user.username
              }
            >
              {session.user.username ? 'Change username' : 'Save username'}
            </button>
          </form>
          <div className="account-card">
            <h2>Open competitions</h2>
            <p>
              Each sport has its own portfolio. Weekly rankings begin after a
              full competition period.
            </p>
            {!session.user.username && (
              <p>Choose a username before joining a competition.</p>
            )}
            {open.length === 0 ? (
              <p>No competitions are open for enrollment.</p>
            ) : (
              <ul className="account-list">
                {open.map((competition) => (
                  <li key={competition.id}>
                    <h3>
                      {competition.name} / {competition.league}{' '}
                      {competition.season}
                    </h3>
                    {competition.member_status ? (
                      <p>You are a member.</p>
                    ) : (
                      <>
                        <p>
                          Starting cash if you join now:{' '}
                          {competition.starting_cash_cents === null
                            ? 'unavailable'
                            : dollars(competition.starting_cash_cents)}
                        </p>
                        <button
                          className="button button-dark"
                          disabled={
                            busy ||
                            !token ||
                            !session.user!.username ||
                            competition.starting_cash_cents === null
                          }
                          onClick={() => void join(competition)}
                        >
                          Join {competition.name}
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {config?.enabled &&
              config.turnstileSiteKey &&
              open.some((competition) => !competition.member_status) && (
                <Turnstile
                  siteKey={config.turnstileSiteKey}
                  action="join"
                  onToken={setToken}
                  resetKey={resetKey}
                />
              )}
          </div>
          <div className="account-card">
            <h2>Your competitions</h2>
            {memberships.length === 0 ? (
              <p>You have not joined a competition yet.</p>
            ) : (
              <ul className="account-list">
                {memberships.map((member) => (
                  <li key={member.id}>
                    <h3>
                      {member.name} / {member.season}
                    </h3>
                    <p>
                      {member.status.toLowerCase()} / Cash{' '}
                      {dollars(member.cash_balance_cents)}
                    </p>
                    {member.status === 'SUSPENDED' && (
                      <p>You can view your portfolio. Trading is suspended.</p>
                    )}
                    <PortfolioDetails competitionId={member.id} />
                    <Link
                      className="button button-dark"
                      to={`/competitions/${encodeURIComponent(member.id)}/dashboard`}
                    >
                      Open competition
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {session.user.role === 'admin' && (
            <Administration csrf={session.csrfToken!} />
          )}
        </>
      )}
      <Link className="text-link" to="/rules">
        Read the competition rules
      </Link>
    </section>
  );
}

function PortfolioDetails({ competitionId }: { competitionId: string }) {
  const [result, setResult] = useState<{
    holdings: {
      player_id: string;
      quantity: number;
      total_cost_basis_cents: number;
    }[];
  } | null>(null);
  const [error, setError] = useState('');
  return (
    <div>
      <button
        type="button"
        className="text-link"
        onClick={() =>
          void api<typeof result>(
            `/api/competitions/${encodeURIComponent(competitionId)}/my-portfolio`,
          )
            .then(setResult)
            .catch((error) => setError(error.message))
        }
      >
        View holdings
      </button>
      {error && <p role="alert">{error}</p>}
      {result &&
        (result.holdings.length ? (
          <ul>
            {result.holdings.map((holding) => (
              <li key={holding.player_id}>
                {holding.quantity} shares / Cost{' '}
                {dollars(holding.total_cost_basis_cents)}
              </li>
            ))}
          </ul>
        ) : (
          <p>No shares held.</p>
        ))}
    </div>
  );
}

function Administration({ csrf }: { csrf: string }) {
  const [competitions, setCompetitions] = useState<Competition[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const result = await api<{ competitions: Competition[] }>(
      '/api/admin/competitions',
      signal,
    );
    if (!signal?.aborted) setCompetitions(result.competitions);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    // refresh updates state only after the awaited API response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [refresh]);
  const competition = competitions.find((c) => c.id === selected);
  return (
    <>
      <CreateCompetition
        csrf={csrf}
        onCreated={async (id) => {
          setSelected(id);
          await refresh();
        }}
      />
      <section className="account-card" aria-labelledby="administration-title">
        <h2 id="administration-title">Administration</h2>
        {error && <p role="alert">{error}</p>}
        <label htmlFor="admin-competition">Competition</label>
        <select
          id="admin-competition"
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">Choose a competition</option>
          {competitions.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} / {c.season}
            </option>
          ))}
        </select>
        {competitions.length === 0 && (
          <p>No competitions have been configured yet.</p>
        )}
        {competition && (
          <>
            <p>
              {competition.status
                ? `${competition.status.toLowerCase()} / `
                : ''}
              enrollment {competition.enrollment_enabled ? 'open' : 'closed'}
            </p>
            <AdminLinks competitionId={competition.id} />
          </>
        )}
      </section>
      {selected && (
        <CompetitionSettings
          key={`settings-${selected}`}
          competitionId={selected}
          csrf={csrf}
        />
      )}
    </>
  );
}
