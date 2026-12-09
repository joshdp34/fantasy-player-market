import { afterEach, beforeEach, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import { app, type AppBindings } from '../../src/worker/app';
import { hash } from '../../src/worker/auth/security';

let f: Awaited<ReturnType<typeof tradingDatabase>>;
beforeEach(async () => {
  f = await tradingDatabase();
  await f.run("UPDATE users SET role='admin' WHERE id='alice'");
  // D27 allows one NFL competition per season; keep the helper's two
  // isolation competitions out of the way of the creation route by moving
  // them to the basketball league, which has no players here. The league is
  // fixed once a competition exists, so this fixture lifts that guard.
  await f.run('DROP TRIGGER competition_league_fixed');
  await f.run("UPDATE competitions SET league='NCAAM' WHERE id IN ('a','b')");
  await f.run(
    `INSERT INTO players(id,external_player_id,display_name,position,status) VALUES
    ('nflverse:wr1','wr1','Last Year Receiver','WR','ACTIVE'),
    ('nflverse:rb2','rb2','Corrected Back','RB','ACTIVE'),
    ('nflverse:te3','te3','Inactive End','TE','ACTIVE'),
    ('nflverse:k4','k4','Kicker','K','ACTIVE'),
    ('nflverse:rb5','rb5','Released Back','RB','RELEASED'),
    ('nflverse:wr6','wr6','New Receiver','WR','ACTIVE')`,
  );
  await f.run(
    `INSERT INTO games(id,external_game_id,season,season_type,week,home_team,away_team,status) VALUES
    ('g-2025-3','g-2025-3',2025,'REG',3,'AAA','BBB','FINAL'),
    ('g-2025-5','g-2025-5',2025,'REG',5,'AAA','BBB','FINAL'),
    ('g-2026-2','g-2026-2',2026,'REG',2,'AAA','BBB','FINAL')`,
  );
  for (let week = 1; week <= 17; week++) await addImport(2025, week);
  // Week 5 is revised: the newer import records rb2 as inactive.
  await addImport(2025, 5, 2);
  await addImport(2026, 2);
  await stat(2025, 3, 1, 'nflverse:wr1', 'PLAYED', 'g-2025-3');
  await stat(2025, 5, 1, 'nflverse:rb2', 'PLAYED', 'g-2025-5');
  await stat(2025, 5, 2, 'nflverse:rb2', 'INACTIVE', 'g-2025-5');
  await stat(2025, 3, 1, 'nflverse:te3', 'INACTIVE', 'g-2025-3');
  for (const player of ['nflverse:k4', 'nflverse:rb5']) {
    await stat(2025, 3, 1, player, 'PLAYED', 'g-2025-3');
    await stat(2026, 2, 1, player, 'PLAYED', 'g-2026-2');
  }
  await stat(2026, 2, 1, 'nflverse:wr6', 'PLAYED', 'g-2026-2');
  await seal();
});
afterEach(async () => {
  await f?.close();
});

/** Starts a staging import; seal() completes every staging import. */
async function addImport(season: number, week: number, revision = 1) {
  const id = `i-${season}-${week}-${revision}`;
  await f.run(
    `INSERT INTO data_imports(id,provider,source_checksum,schema_version,manifest_json,retrieved_at)
    VALUES(?,'nflverse',?,'fpm-nflverse-v1',?,?)`,
    id,
    `sum-${season}-${week}-${revision}`,
    JSON.stringify({ season, week, chunks: [] }),
    revision,
  );
  await f.run(
    "INSERT INTO import_receipts(import_id,credential_actor,mode,issues_json,accepted_at) VALUES(?,'test','AUTOMATIC','[]',1)",
    id,
  );
}
async function seal() {
  await f.run(
    "UPDATE data_imports SET status='COMPLETE',completed_at=retrieved_at WHERE status='STAGING'",
  );
}
async function stat(
  season: number,
  week: number,
  revision: number,
  playerId: string,
  participation: string,
  gameId: string,
) {
  await f.run(
    `INSERT INTO player_game_stats(id,import_id,player_id,game_id,participation_status,participation_evidence_json) VALUES(?,?,?,?,?,'{}')`,
    `${playerId}:${season}-${week}-${revision}`,
    `i-${season}-${week}-${revision}`,
    playerId,
    gameId,
    participation,
  );
}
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

it('fills a draft pool with eligible players who played last season', async () => {
  const { id } = (await (
    await call('competitions', {
      name: 'NFL market',
      description: '',
      season: 2026,
      startsAt: 1,
      percentileBp: 2500,
      minimumPopulation: 50,
    })
  ).json()) as { id: string };
  // Week 18 of 2025 has no complete import yet.
  expect(await (await call(`competitions/${id}/pool/eligible`)).json()).toEqual(
    {
      league: 'NFL',
      historySeason: 2025,
      missingWeeks: [18],
      candidates: [
        {
          playerId: 'nflverse:wr1',
          name: 'Last Year Receiver',
          position: 'WR',
          team: null,
          games: 1,
          averageMinutes: null,
          lastWeek: 3,
        },
      ],
    },
  );
  const blocked = await call(`competitions/${id}/pool/fill`, {});
  expect(blocked.status).toBe(409);
  expect(await blocked.json()).toMatchObject({
    error: { code: 'HISTORY_INCOMPLETE' },
  });

  await addImport(2025, 18);
  await seal();
  // A kicker, a released player, an inactive-only player and a player whose
  // newest revision is inactive are left out.
  expect(await (await call(`competitions/${id}/pool/fill`, {})).json()).toEqual(
    { added: 1, poolSize: 1 },
  );
  expect(
    await f.first(
      "SELECT details_json FROM audit_logs WHERE competition_id=? AND action='POOL_FILLED'",
      id,
    ),
  ).toEqual({
    details_json: JSON.stringify({
      historySeason: 2025,
      playerIds: ['nflverse:wr1'],
    }),
  });
  // Filling again adds nobody.
  expect(await (await call(`competitions/${id}/pool/fill`, {})).json()).toEqual(
    { added: 0, poolSize: 1 },
  );
});

it('refuses to fill an initialized pool', async () => {
  const response = await call('competitions/a/pool/fill', {});
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    error: { code: 'POOL_FROZEN' },
  });
});

it('proposes players who played this season once the market is initialized', async () => {
  await f.run("UPDATE competitions SET league='NFL' WHERE id='a'");
  // Competition a is active but has no initialization record yet.
  expect(await (await call('competitions/a/market/proposals')).json()).toEqual({
    season: 2026,
    proposals: [],
  });
  await f.run(
    "INSERT INTO market_initializations(competition_id,settings_version,first_week,body_json) VALUES('a',1,1,'{}')",
  );
  expect(await (await call('competitions/a/market/proposals')).json()).toEqual({
    season: 2026,
    proposals: [
      {
        playerId: 'nflverse:wr6',
        name: 'New Receiver',
        position: 'WR',
        team: null,
        games: 1,
        averageMinutes: null,
        lastWeek: 2,
      },
    ],
  });
  // Proposals add nothing by themselves.
  expect(
    await f.first(
      "SELECT COUNT(*) n FROM competition_players WHERE competition_id='a' AND player_id='nflverse:wr6'",
    ),
  ).toEqual({ n: 0 });
});

it('removes released players from a draft pool', async () => {
  const { id } = (await (
    await call('competitions', {
      name: 'NFL market',
      description: '',
      season: 2026,
      startsAt: 1,
      percentileBp: 2500,
      minimumPopulation: 50,
    })
  ).json()) as { id: string };
  await call(`competitions/${id}/pool/add`, {
    playerIds: ['nflverse:wr1', 'nflverse:wr6'],
  });
  // A later import releases one pooled player.
  await f.run("UPDATE players SET status='RELEASED' WHERE id='nflverse:wr1'");
  expect(
    await (await call(`competitions/${id}/pool/remove-released`, {})).json(),
  ).toEqual({ removed: 1, poolSize: 1 });
  expect(
    await f.first(
      "SELECT details_json FROM audit_logs WHERE competition_id=? AND action='POOL_PLAYERS_REMOVED'",
      id,
    ),
  ).toEqual({
    details_json: JSON.stringify({
      playerIds: ['nflverse:wr1'],
      released: true,
    }),
  });
  // An initialized pool cannot change.
  await f.run("UPDATE players SET status='RELEASED' WHERE id='qb'");
  const frozen = await call('competitions/a/pool/remove-released', {});
  expect(frozen.status).toBe(409);
});
