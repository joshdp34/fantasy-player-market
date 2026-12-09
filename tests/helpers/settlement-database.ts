import { tradingDatabase } from './trading-database';
import { smallFixture } from './import-fixture';
import {
  registerImport,
  stageChunk,
  completeImport,
  readImportHistory,
} from '../../src/worker/imports/service';
import { initializeMarket } from '../../src/shared/engine/initialization';
import {
  storeSchedule,
  type Schedule,
} from '../../src/worker/settlement/schedule';
import type { ImportRecord } from '../../src/shared/import-contract';

export const playerId = 'nflverse:00-0023459';
export async function importWeek(
  db: D1Database,
  season: number,
  week: number,
  kickoff: number,
  mutate?: (row: ImportRecord) => void,
) {
  const fixture = await smallFixture((row) => {
    row.game = {
      ...row.game!,
      id: `${season}_${String(week).padStart(2, '0')}_PIT_NYJ`,
      season,
      week,
      kickoffAt: new Date(kickoff).toISOString(),
      finalObservedAt: new Date(kickoff + 4 * 3600000).toISOString(),
      status: 'FINAL',
    };
    row.stats = Object.fromEntries(
      Object.keys(row.stats!).map((key) => [
        key,
        key === 'passing_yards' ? 500 : 0,
      ]),
    ) as ImportRecord['stats'];
    mutate?.(row);
  }, !!mutate);
  fixture.manifest.season = season;
  fixture.manifest.week = week;
  fixture.manifest.retrievedAt = new Date(kickoff + 5 * 3600000).toISOString();
  const registered = await registerImport(db, fixture.manifest);
  await stageChunk(db, registered.id, 0, fixture.chunks[0]!);
  await completeImport(db, registered.id, 'test');
  return registered.id;
}
export async function settlementDatabase(
  week = 1,
  options: { continuous?: boolean; formulaVersion?: string } = {},
) {
  const f = await tradingDatabase({
    playerIds: [playerId],
    week,
    formulaVersion: options.formulaVersion,
  });
  try {
    await f.run(
      "UPDATE players SET external_player_id='00-0023459' WHERE id=?",
      playerId,
    );
    await f.run("UPDATE users SET role='admin' WHERE id='alice'");
    if (options.continuous)
      await f.run(
        "UPDATE competitions SET continuous=1,ends_at=? WHERE id='a'",
        Number.MAX_SAFE_INTEGER,
      );
    else
      await f.run(
        "UPDATE competitions SET ends_at=? WHERE id='a'",
        Date.now() + 365 * 86400000,
      );
    const old = await importWeek(f.db, 2025, 18, Date.now() - 365 * 86400000);
    const history = (await readImportHistory(f.db, old, ['00-0023459']))
      .history;
    const snapshot = initializeMarket({
      snapshotId: 'test-initial',
      asOf: new Date().toISOString(),
      seasons: [2025],
      eligiblePlayers: [{ playerId, position: 'QB', history }],
    });
    await f.run(
      "INSERT INTO market_initializations(competition_id,settings_version,first_week,body_json) VALUES('a',1,?,?)",
      week,
      JSON.stringify({ snapshot, history }),
    );
    const cutoff = Date.now() - 8 * 86400000;
    const currentImport = await importWeek(f.db, 2026, week, cutoff);
    const schedule: Schedule = {
      season: 2026,
      retrievedAt: new Date().toISOString(),
      source: 'https://example.test/schedule',
      complete: true,
      games: [
        {
          id: `2026_${String(week).padStart(2, '0')}_PIT_NYJ`,
          week,
          homeTeam: 'NYJ',
          awayTeam: 'PIT',
          kickoffAt: new Date(cutoff).toISOString(),
          status: 'FINAL',
        },
        {
          id: '2026_02_PIT_NYJ',
          week: 2,
          homeTeam: 'NYJ',
          awayTeam: 'PIT',
          kickoffAt: new Date(Date.now() + 2 * 86400000).toISOString(),
          status: 'SCHEDULED',
        },
      ],
    };
    return {
      ...f,
      schedule,
      currentImport,
      cutoff,
      lock: async () => {
        if (
          !(await f.first(
            'SELECT id FROM schedule_snapshots WHERE season=2026',
          ))
        )
          await storeSchedule(f.db, schedule);
        return f.run(
          "UPDATE market_periods SET closes_at=?,status='LOCKED' WHERE id='p-a'",
          cutoff,
        );
      },
    };
  } catch (error) {
    await f.close();
    throw error;
  }
}
