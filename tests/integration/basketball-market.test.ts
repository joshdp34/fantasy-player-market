import { afterEach, beforeEach, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import { app, type AppBindings } from '../../src/worker/app';
import { hash } from '../../src/worker/auth/security';
import { storeSchedule } from '../../src/worker/settlement/schedule';
import { NCAAM } from '../../src/shared/sports';

let f: Awaited<ReturnType<typeof tradingDatabase>>;
beforeEach(async () => {
  f = await tradingDatabase();
  await f.run("UPDATE users SET role='admin' WHERE id='alice'");
});
afterEach(async () => {
  await f?.close();
});

async function call(path: string, body?: unknown) {
  const token = f.session.token;
  const env: AppBindings = {
    DB: f.db,
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'local',
    DEMO_DATA: 'false',
    AUTH_BYPASS: 'false',
    APP_ORIGIN: 'http://localhost',
  };
  return app.request(
    `http://localhost/api/admin/${path}`,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: 'http://localhost',
        'Content-Type': 'application/json',
        Cookie: `__Host-fpm_session=${token}`,
        'X-CSRF-Token': await hash(`csrf:${token}`),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
}
const create = () =>
  call('competitions', {
    name: 'College basketball',
    description: '',
    league: 'NCAAM',
    season: 2026,
    startsAt: 1,
    percentileBp: 5000,
    minimumPopulation: 1,
  });

/** A fictional season: regular weeks 1-3, then a conference tournament. */
async function schedule() {
  const game = (id: string, week: number, kind = 'REGULAR') => ({
    id,
    week,
    kind,
    homeTeam: `h${id}`,
    awayTeam: `a${id}`,
    kickoffAt: new Date(
      Date.parse('2025-11-04T01:00:00Z') + (week - 1) * 7 * 86400000,
    ).toISOString(),
    status: 'SCHEDULED',
  });
  await storeSchedule(f.db, {
    league: 'NCAAM',
    season: 2026,
    retrievedAt: new Date().toISOString(),
    source: 'https://example.test/schedule',
    complete: true,
    weekOneStartsOn: '2025-11-03',
    teams: [
      { id: 'h1', name: 'Lakeside', abbreviation: 'LAK' },
      { id: 'a1', name: 'Hillcrest', abbreviation: null },
    ],
    games: [
      game('1', 1),
      game('2', 2),
      game('3', 3),
      game('4', 4, 'CONFERENCE_TOURNAMENT'),
    ],
  });
}

it('creates a basketball competition from the league defaults and stored schedule', async () => {
  const missing = await create();
  expect(missing.status).toBe(409);
  expect(
    ((await missing.json()) as { error: { code: string } }).error.code,
  ).toBe('SCHEDULE_REQUIRED');
  await schedule();
  const response = await create();
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  expect(id).toMatch(/^ncaam-2026-/);
  expect(
    await f.first(
      `SELECT c.sport,c.league,c.final_week AS finalWeek,s.fantasy_scoring_json AS scoring,s.performance_weights_json AS weights
      FROM competitions c JOIN competition_settings s ON s.competition_id=c.id AND s.version=1 WHERE c.id=?`,
      id,
    ),
  ).toEqual({
    sport: 'basketball',
    league: 'NCAAM',
    finalWeek: 3,
    scoring: JSON.stringify(NCAAM.scoring),
    weights: JSON.stringify(NCAAM.weights),
  });
  // Team names go to team_names, outside the snapshot body.
  expect(
    (
      await f.db
        .prepare(
          "SELECT team_id,name,abbreviation FROM team_names WHERE league='NCAAM' ORDER BY team_id",
        )
        .all()
    ).results,
  ).toEqual([
    { team_id: 'a1', name: 'Hillcrest', abbreviation: null },
    { team_id: 'h1', name: 'Lakeside', abbreviation: 'LAK' },
  ]);
  expect(
    await f.first(
      "SELECT json_type(body_json,'$.teams') AS teams FROM schedule_snapshots WHERE league='NCAAM'",
    ),
  ).toEqual({ teams: null });
  // One competition per league and season; the NFL 2026 fixtures do not count.
  expect((await create()).status).toBe(409);
});

it('fills a basketball pool from this season under D33 item 5', async () => {
  await schedule();
  const { id } = (await (await create()).json()) as { id: string };
  await f.run(
    `INSERT INTO data_imports(id,provider,source_checksum,schema_version,manifest_json,retrieved_at)
    VALUES('h1','hoopR','sum','fpm-hoopr-v1','{"season":2026,"week":1,"chunks":[]}',1)`,
  );
  await f.run(
    "INSERT INTO import_receipts(import_id,credential_actor,mode,issues_json,accepted_at) VALUES('h1','test','AUTOMATIC','[]',1)",
  );
  // Six fictional players: games played and average minutes decide entry.
  const players: [string, string, number[]][] = [
    ['espn:1', 'G', [20, 20, 20, 20, 20]],
    ['espn:2', 'F', [10, 10, 10, 10, 10]],
    ['espn:3', 'C', [30, 30, 30, 30]],
    ['espn:4', 'C', [15, 15, 15, 15, 15, 0]],
    ['espn:5', 'G', [40, 40, 40, 40, 40]],
    ['espn:6', 'F', [16, 16, 16, 16, 16]],
  ];
  for (let game = 1; game <= 6; game++)
    await f.run(
      "INSERT INTO games(id,external_game_id,season,season_type,week,home_team,away_team,status) VALUES(?,?,2026,'REG',1,'1','2','FINAL')",
      `espn:g${game}`,
      `g${game}`,
    );
  for (const [playerId, position, minutes] of players) {
    await f.run(
      `INSERT INTO players(id,external_player_id,provider,sport,league,display_name,position,status)
      VALUES(?,?,'hoopR','basketball','NCAAM',?,?,?)`,
      playerId,
      playerId.slice(5),
      `Player ${playerId.slice(5)}`,
      position,
      playerId === 'espn:5' ? 'RELEASED' : 'ACTIVE',
    );
    for (const [index, value] of minutes.entries())
      await f.run(
        `INSERT INTO player_game_stats(id,import_id,player_id,game_id,participation_status,participation_evidence_json,minutes)
        VALUES(?,'h1',?,?,?,'{}',?)`,
        `${playerId}:${index}`,
        playerId,
        `espn:g${index + 1}`,
        // A did-not-play game is not a game played.
        value === 0 ? 'DID_NOT_PLAY' : 'PLAYED',
        value,
      );
  }
  await f.run(
    "UPDATE data_imports SET status='COMPLETE',completed_at=1 WHERE id='h1'",
  );
  const eligible = (await (
    await call(`competitions/${id}/pool/eligible`)
  ).json()) as {
    historySeason: number;
    missingWeeks: number[];
    candidates: { playerId: string; games: number; averageMinutes: number }[];
  };
  expect(eligible.historySeason).toBe(2026);
  expect(eligible.missingWeeks).toEqual([]);
  expect(
    eligible.candidates.map((c) => [c.playerId, c.games, c.averageMinutes]),
  ).toEqual([
    ['espn:4', 5, 15],
    ['espn:6', 5, 16],
    ['espn:1', 5, 20],
  ]);
  expect(
    await (await call(`competitions/${id}/pool/fill`, {})).json(),
  ).toMatchObject({ poolSize: 3 });
  // A forward cannot join an NFL pool, and a quarterback cannot join this one.
  const wrong = await call(`competitions/${id}/pool/add`, {
    playerIds: ['qb'],
  });
  expect(wrong.status).toBe(409);
});
