import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { api } from '../api/request';
import { MarketAdministration } from './MarketAdmin';
import { MemberViewer } from './MemberAdmin';

interface Competition {
  id: string;
  name: string;
  season: number;
  status: string;
  enrollment_enabled: number;
}
interface Member {
  user_id: string;
  username: string | null;
  display_name: string;
  is_sim: number;
  status: string;
}

const ADMIN_SECTIONS = [
  { path: 'members', title: 'Membership administration' },
  { path: 'market', title: 'Market administration' },
  { path: 'portfolios', title: 'Member portfolios' },
] as const;

const adminPath = (competitionId: string, section: string) =>
  `/admin/${encodeURIComponent(competitionId)}/${section}`;

/** Links to the administrator pages for one competition. */
export function AdminLinks({ competitionId }: { competitionId: string }) {
  return (
    <nav aria-label="Competition administration">
      <ul className="account-list">
        {ADMIN_SECTIONS.map((s) => (
          <li key={s.path}>
            <Link to={adminPath(competitionId, s.path)}>{s.title}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * Administrator pages at /admin/:competitionId/:section. The server checks
 * the administrator role on every request; this page only arranges them.
 */
export function AdminPage() {
  const { competitionId = '', section = '' } = useParams();
  const [csrf, setCsrf] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [competition, setCompetition] = useState<Competition | null>(null);
  const [error, setError] = useState('');
  const loadCompetition = useCallback(
    async (signal?: AbortSignal) => {
      const result = await api<{ competitions: Competition[] }>(
        '/api/admin/competitions',
        signal,
      );
      if (!signal?.aborted)
        setCompetition(
          result.competitions.find((c) => c.id === competitionId) ?? null,
        );
    },
    [competitionId],
  );
  useEffect(() => {
    const controller = new AbortController();
    void api<{
      user: { role: string } | null;
      csrfToken: string | null;
    }>('/api/auth/me', controller.signal)
      .then(async (me) => {
        if (controller.signal.aborted) return;
        setCsrf(me.csrfToken);
        setIsAdmin(me.user?.role === 'admin');
        if (me.user?.role === 'admin') await loadCompetition(controller.signal);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError((e as Error).message);
      });
    return () => controller.abort();
  }, [loadCompetition]);
  const current = ADMIN_SECTIONS.find((s) => s.path === section);
  return (
    <section className="page-section account-page">
      <p className="eyebrow">Administration</p>
      <h1>{current?.title ?? 'Page not found'}</h1>
      <p>
        <Link to="/account">Back to your account</Link>
        {competition && ` / ${competition.name} / ${competition.season}`}
      </p>
      <nav className="competition-nav" aria-label="Administration pages">
        {ADMIN_SECTIONS.map((s) => (
          <NavLink key={s.path} to={adminPath(competitionId, s.path)}>
            {s.title}
          </NavLink>
        ))}
      </nav>
      {error && <p role="alert">{error}</p>}
      {isAdmin === null && !error && <p role="status">Loading...</p>}
      {isAdmin === false && (
        <p role="alert">Administrator access is required for this page.</p>
      )}
      {isAdmin && csrf && current && (
        <>
          {section === 'members' && (
            <MembershipAdmin
              competitionId={competitionId}
              competition={competition}
              csrf={csrf}
              onChange={() => loadCompetition()}
            />
          )}
          {section === 'market' && (
            <MarketAdministration
              key={competitionId}
              competitionId={competitionId}
              csrf={csrf}
            />
          )}
          {section === 'portfolios' && (
            <MemberViewer key={competitionId} competitionId={competitionId} />
          )}
        </>
      )}
    </section>
  );
}

/** Enrollment and member status for one competition. */
function MembershipAdmin({
  competitionId,
  competition,
  csrf,
  onChange,
}: {
  competitionId: string;
  competition: Competition | null;
  csrf: string;
  onChange: () => Promise<void>;
}) {
  const base = `/api/admin/competitions/${encodeURIComponent(competitionId)}`;
  const [members, setMembers] = useState<Member[]>([]);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const detail = await api<{ members: Member[] }>(
        `${base}/members`,
        signal,
      );
      if (!signal?.aborted) setMembers(detail.members);
    },
    [base],
  );
  useEffect(() => {
    const controller = new AbortController();
    // refresh updates state only after the awaited API response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(controller.signal).catch((e) => {
      if (!controller.signal.aborted) setError((e as Error).message);
    });
    return () => controller.abort();
  }, [refresh]);
  async function change(path: string, body: unknown) {
    setBusy(true);
    setError('');
    try {
      await api(`${base}/${path}`, undefined, body, csrf);
      await refresh();
      await onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="account-card" aria-labelledby="administration-title">
      <h2 id="administration-title">Membership administration</h2>
      {error && <p role="alert">{error}</p>}
      <p>Enrollment: {competition?.enrollment_enabled ? 'open' : 'closed'}</p>
      <div className="account-actions">
        <button
          className="button button-dark"
          disabled={busy}
          onClick={() => void change('enrollment', { enabled: true })}
        >
          Open enrollment
        </button>
        <button
          className="button button-dark"
          disabled={busy}
          onClick={() => void change('enrollment', { enabled: false })}
        >
          Close enrollment
        </button>
      </div>
      <label htmlFor="review-reason">Reason for status change</label>
      <input
        id="review-reason"
        value={reason}
        maxLength={500}
        onChange={(event) => setReason(event.target.value)}
      />
      <h3>Members ({members.length})</h3>
      <ul className="account-list">
        {members.map((member) => (
          <li key={member.user_id}>
            <p>
              {member.username ?? 'No username'} ({member.display_name})
              {member.is_sim ? ' / simulated' : ''} /{' '}
              {member.status.toLowerCase()}
            </p>
            {member.status !== 'WITHDRAWN' && (
              <button
                disabled={busy || !reason.trim()}
                onClick={() =>
                  void change(
                    `members/${encodeURIComponent(member.user_id)}/status`,
                    {
                      status:
                        member.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED',
                      reason,
                    },
                  )
                }
              >
                {member.status === 'SUSPENDED' ? 'Reactivate' : 'Suspend'}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
