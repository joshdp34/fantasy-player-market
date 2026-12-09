import { afterEach, beforeEach, expect, it } from 'vitest';
import { settlementDatabase } from '../helpers/settlement-database';
import { dispatchScheduleRefresh } from '../../src/worker/settlement/dispatch';
import { runMarketJobs } from '../../src/worker/settlement/jobs';

let f: Awaited<ReturnType<typeof settlementDatabase>>;
let calls: { url: string; init: RequestInit }[];
let reply: () => Response;
const github = (async (url: string, init: RequestInit) => {
  calls.push({ url, init });
  return reply();
}) as unknown as typeof fetch;
const config = {
  token: 'github_pat_test',
  repository: 'joshdp34/fantasy-player-market',
};
const hour = 3600000;
beforeEach(async () => {
  f = await settlementDatabase();
  await f.lock(); // stores a schedule retrieved now
  calls = [];
  reply = () => new Response(null, { status: 204 });
});
afterEach(async () => {
  await f?.close();
});

it('starts the schedule workflow only when a refresh is due', async () => {
  const now = Date.now();
  expect(await dispatchScheduleRefresh(f.db, config, github, now)).toBe(
    'NOT_DUE',
  );
  // Six hours after retrieval, with no kickoff within six hours.
  expect(
    await dispatchScheduleRefresh(f.db, config, github, now + 6 * hour + 1),
  ).toBe('STARTED');
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe(
    'https://api.github.com/repos/joshdp34/fantasy-player-market/actions/workflows/nflverse-schedule.yml/dispatches',
  );
  expect(calls[0]!.init.method).toBe('POST');
  expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ ref: 'main' });
  expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(
    'Bearer github_pat_test',
  );
  // The workflow is given ten minutes before another start.
  expect(
    await dispatchScheduleRefresh(f.db, config, github, now + 6 * hour + 5e5),
  ).toBe('WAITING');
  expect(
    await dispatchScheduleRefresh(
      f.db,
      config,
      github,
      now + 6 * hour + 6e5 + 1,
    ),
  ).toBe('STARTED');
  expect(calls).toHaveLength(2);
  expect(
    await f.first(
      "SELECT status,attempts FROM job_checkpoints WHERE id='schedule-dispatch'",
    ),
  ).toEqual({ status: 'COMPLETE', attempts: 2 });
});

it('records a rejected start without the token and keeps the job running', async () => {
  reply = () => new Response('Bad credentials', { status: 401 });
  const later = Date.now() + 7 * hour;
  expect(await dispatchScheduleRefresh(f.db, config, github, later)).toBe(
    'FAILED',
  );
  const row = (await f.first(
    "SELECT status,checkpoint_json FROM job_checkpoints WHERE id='schedule-dispatch'",
  )) as { status: string; checkpoint_json: string };
  expect(row.status).toBe('FAILED');
  expect(JSON.parse(row.checkpoint_json)).toEqual({
    httpStatus: 401,
    message: 'Bad credentials',
  });
  expect(row.checkpoint_json).not.toContain('github_pat');
  // Without a token or with a malformed repository, nothing is sent.
  for (const missing of [
    {},
    { token: 'x' },
    { token: 'x', repository: 'not a repo' },
  ])
    expect(await dispatchScheduleRefresh(f.db, missing, github, later)).toBe(
      'NOT_CONFIGURED',
    );
  expect(calls).toHaveLength(1);
  // The market job reports the dispatch and still does its other work.
  const result = await runMarketJobs(f.db, {});
  expect(result.scheduleRefresh).toBe('NOT_CONFIGURED');
  expect(result.processed).toBeGreaterThan(0);
});

it('starts the basketball schedule workflow with its season', async () => {
  await f.run('DROP TRIGGER competition_league_fixed');
  await f.run("UPDATE competitions SET league='NCAAM',sport='basketball'");
  const now = Date.now();
  // No NCAAM schedule is stored, so a refresh is due at once.
  expect(await dispatchScheduleRefresh(f.db, config, github, now)).toBe(
    'STARTED',
  );
  expect(calls.map((call) => call.url)).toEqual([
    'https://api.github.com/repos/joshdp34/fantasy-player-market/actions/workflows/hoopr-schedule.yml/dispatches',
  ]);
  expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
    ref: 'main',
    inputs: { season: '2026' },
  });
  expect(
    await f.first(
      "SELECT status FROM job_checkpoints WHERE id='schedule-dispatch:NCAAM'",
    ),
  ).toEqual({ status: 'COMPLETE' });
  expect(await dispatchScheduleRefresh(f.db, config, github, now + 1)).toBe(
    'WAITING',
  );
});
