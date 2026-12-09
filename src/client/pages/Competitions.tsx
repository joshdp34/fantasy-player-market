import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  api,
  path,
  seasonLabel,
  sportOf,
  type Membership,
  type Session,
} from '../api/participant';

import { Participant } from './Participant';

export function Competitions({
  view = 'dashboard',
  compact = false,
}: {
  view?: string;
  compact?: boolean;
}) {
  const { competitionId } = useParams();
  const [state, setState] = useState<{
      session: Session;
      memberships: Membership[];
    } | null>(null),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const session = await api<Session>('/api/auth/me', controller.signal);
      const memberships = session.user
        ? (
            await api<{ memberships: Membership[] }>(
              '/api/competitions',
              controller.signal,
            )
          ).memberships
        : [];
      if (!controller.signal.aborted) {
        setState({
          session,
          memberships: memberships.filter((m) =>
            ['ACTIVE', 'SUSPENDED'].includes(m.status),
          ),
        });
        setError('');
      }
    })().catch((e) => {
      if (!controller.signal.aborted)
        setError(
          e instanceof Error ? e.message : 'Competitions could not be loaded.',
        );
    });
    return () => controller.abort();
  }, [retry, competitionId]);
  const member = state?.memberships.find((m) => m.id === competitionId);
  if (competitionId && state?.session.user && member)
    return (
      <Participant
        key={`${competitionId}:${state.session.user.id}`}
        competitionId={competitionId}
        session={state.session}
        memberships={state.memberships}
      />
    );
  return (
    <section
      className={compact ? 'competition-picker' : 'page-section participant'}
    >
      {!compact && (
        <>
          <p className="eyebrow">Your season</p>
          <h1>
            {view === 'portfolio' ? 'Your portfolio' : 'Your competitions'}
          </h1>
        </>
      )}
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <button
            className="button button-dark"
            onClick={() => setRetry((r) => r + 1)}
          >
            Retry competitions
          </button>
        </div>
      ) : !state ? (
        <p role="status">Loading competitions...</p>
      ) : (
        <>
          {competitionId && !member && (
            <p role="status">
              This competition is unavailable for your account.
            </p>
          )}
          {!state.session.user ? (
            <p>
              Sign in and request competition membership to receive your
              starting virtual cash after approval.
            </p>
          ) : !state.memberships.length ? (
            <p>
              Your approved competitions will appear here. Pending requests are
              listed in your account.
            </p>
          ) : (
            <div className="competition-grid">
              {state.memberships.map((m) => (
                <Link
                  className="competition-link"
                  key={m.id}
                  to={path(m.id, view)}
                >
                  <span className="eyebrow">
                    {sportOf(m.league).name} · {seasonLabel(m.league, m.season)}{' '}
                    season · {m.status === 'SUSPENDED' ? 'Read only' : 'Member'}
                  </span>
                  <strong>{m.name}</strong>
                  <span>Open {view} →</span>
                </Link>
              ))}
            </div>
          )}
          <Link className="text-link" to="/account">
            {state.session.user ? 'Manage membership' : 'Open your account'}
          </Link>
        </>
      )}
    </section>
  );
}
