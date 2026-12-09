import { scheduleDue, type ScheduleLeague } from './schedule';

/** The GitHub workflow that runs scripts/import-schedule.R. */
export const SCHEDULE_WORKFLOW = 'nflverse-schedule.yml';
/** Each league's schedule workflow. The NCAAM one runs scripts/import-hoopr-schedule.R. */
export const SCHEDULE_WORKFLOWS: Record<ScheduleLeague, string> = {
  NFL: SCHEDULE_WORKFLOW,
  NCAAM: 'hoopr-schedule.yml',
};
/** A started workflow finishes in under five minutes; this avoids a second start. */
const RETRY_MS = 10 * 60 * 1000;
const checkpoint = (league: ScheduleLeague) =>
  league === 'NFL' ? 'schedule-dispatch' : `schedule-dispatch:${league}`;

export interface DispatchConfig {
  /** Fine-grained token for one repository with Actions read and write. */
  token?: string;
  /** owner/name of the repository holding the workflow. */
  repository?: string;
}
export type DispatchStatus =
  'NOT_CONFIGURED' | 'NOT_DUE' | 'WAITING' | 'STARTED' | 'FAILED';

/**
 * GitHub's own timer for the schedule workflow proved unreliable, so the
 * market job starts it when a refresh is due. The workflow checks again
 * before uploading, and it never publishes prices.
 */
export async function dispatchScheduleRefresh(
  db: D1Database,
  config: DispatchConfig,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<DispatchStatus> {
  const token = config.token?.trim();
  const repository = config.repository?.trim();
  if (!token || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository))
    return 'NOT_CONFIGURED';
  const { results } = await db
    .prepare(
      `SELECT DISTINCT c.league,p.season FROM competitions c JOIN market_periods p ON p.id=c.current_period_id AND p.competition_id=c.id
      WHERE c.status='ACTIVE' AND c.league IN ('NFL','NCAAM') ORDER BY c.league,p.season`,
    )
    .all<{ league: ScheduleLeague; season: number }>();
  const due = new Map<ScheduleLeague, number>();
  for (const { league, season } of results)
    if ((await scheduleDue(db, season, now, league)).due)
      due.set(league, season);
  if (!due.size) return 'NOT_DUE';
  const statuses: DispatchStatus[] = [];
  for (const [league, season] of due)
    statuses.push(
      await start(db, token, repository, league, season, fetcher, now),
    );
  for (const status of ['STARTED', 'FAILED', 'WAITING'] as const)
    if (statuses.includes(status)) return status;
  return 'NOT_DUE';
}

async function start(
  db: D1Database,
  token: string,
  repository: string,
  league: ScheduleLeague,
  season: number,
  fetcher: typeof fetch,
  now: number,
): Promise<DispatchStatus> {
  const id = checkpoint(league);
  // One claim per league per ten minutes, even when two jobs overlap.
  const claim = await db
    .prepare(
      `INSERT INTO job_checkpoints(id,job_type,idempotency_key,status,checkpoint_json,attempts,updated_at)
      VALUES(?,'SCHEDULE_DISPATCH',?,'RUNNING','{}',1,?)
      ON CONFLICT(id) DO UPDATE SET status='RUNNING',attempts=job_checkpoints.attempts+1,updated_at=excluded.updated_at
      WHERE job_checkpoints.updated_at<=?
      RETURNING id`,
    )
    .bind(id, id, now, now - RETRY_MS)
    .first();
  if (!claim) return 'WAITING';
  let status: DispatchStatus = 'STARTED',
    detail: Record<string, unknown> = {};
  try {
    const response = await fetcher(
      `https://api.github.com/repos/${repository}/actions/workflows/${SCHEDULE_WORKFLOWS[league]}/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'fpm-market-job',
          'Content-Type': 'application/json',
        },
        // The NCAAM workflow has no repository variable for its season.
        body: JSON.stringify(
          league === 'NFL'
            ? { ref: 'main' }
            : { ref: 'main', inputs: { season: String(season) } },
        ),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) {
      status = 'FAILED';
      detail = {
        httpStatus: response.status,
        message: (await response.text()).slice(0, 300),
      };
    }
  } catch (error) {
    status = 'FAILED';
    detail = {
      message:
        error instanceof Error ? error.message.slice(0, 300) : 'Request failed',
    };
  }
  await db
    .prepare(
      'UPDATE job_checkpoints SET status=?,checkpoint_json=? WHERE id=? AND updated_at=?',
    )
    .bind(
      status === 'STARTED' ? 'COMPLETE' : 'FAILED',
      JSON.stringify(detail),
      id,
      now,
    )
    .run();
  return status;
}
