import { describe, expect, it } from 'vitest';
import { app, type AppBindings } from '../../src/worker/app';
import {
  importRecordSchema,
  validateDataset,
  readinessIssues,
} from '../../src/shared/import-contract';
import { smallFixture, historicalFixture } from '../helpers/import-fixture';
import { contentHash } from '../../src/worker/imports/service';

describe('import validation', () => {
  it('requires explicit manual evidence for unused and released no-game records', async () => {
    const { record } = await smallFixture();
    const evidence = {
      kind: 'MANUAL',
      reference: 'https://example.test/evidence',
      detail: 'Reviewed player status',
      reason: 'Confirmed participation',
    };
    expect(
      importRecordSchema.safeParse({
        ...record,
        participation: 'DID_NOT_PLAY',
        stats: null,
        evidence,
      }).success,
    ).toBe(true);
    expect(
      importRecordSchema.safeParse({
        ...record,
        participation: 'DID_NOT_PLAY',
        stats: null,
        evidence: { ...record.evidence, kind: 'STATS' },
      }).success,
    ).toBe(false);
    expect(
      importRecordSchema.safeParse({
        ...record,
        participation: 'NO_GAME',
        game: null,
        stats: null,
        evidence,
      }).success,
    ).toBe(true);
    expect(
      importRecordSchema.safeParse({
        ...record,
        participation: 'NO_GAME',
        game: null,
        stats: null,
      }).success,
    ).toBe(false);
  });
  it('matches the R content fingerprint for the real historical artifact', async () => {
    expect(await contentHash(historicalFixture().manifest)).toBe(
      '80e7df23ddc88e2e050377dfe5d529ff338a72bffdce215c610174f28c0d62c4',
    );
  });
  it('blocks provider inactivity assertions and contradictory inactive stats', async () => {
    const { record } = await smallFixture();
    expect(
      importRecordSchema.safeParse({ ...record, participation: 'INACTIVE' })
        .success,
    ).toBe(false);
    expect(
      importRecordSchema.safeParse({
        ...record,
        participation: 'INACTIVE',
        evidence: {
          kind: 'MANUAL',
          reference: 'https://example.test/evidence',
          detail: 'reviewed',
          reason: 'Inactive list',
        },
      }).success,
    ).toBe(false);
  });
  it('accepts D25 roster and snap-count evidence for final games', async () => {
    const { record } = await smallFixture();
    const roster = {
      kind: 'ROSTER',
      reference: 'https://example.test/rosters',
      detail: 'Weekly roster lists the player as game-day inactive',
    };
    const final = { ...record.game!, status: 'FINAL' as const };
    const parse = (row: Record<string, unknown>) =>
      importRecordSchema.safeParse({ ...record, stats: null, ...row }).success;
    expect(
      parse({ participation: 'INACTIVE', game: final, evidence: roster }),
    ).toBe(true);
    expect(
      parse({
        participation: 'INACTIVE',
        game: { ...final, status: 'UNKNOWN', finalObservedAt: null },
        evidence: roster,
      }),
    ).toBe(false);
    expect(
      parse({
        participation: 'DID_NOT_PLAY',
        game: final,
        evidence: { ...roster, kind: 'SNAPS' },
      }),
    ).toBe(true);
    // Roster status alone cannot establish an unused active player.
    expect(
      parse({ participation: 'DID_NOT_PLAY', game: final, evidence: roster }),
    ).toBe(false);
    expect(
      parse({
        participation: 'NOT_ON_GAME_ROSTER',
        game: null,
        evidence: roster,
      }),
    ).toBe(true);
    expect(
      parse({
        participation: 'NOT_ON_GAME_ROSTER',
        game: final,
        evidence: roster,
      }),
    ).toBe(false);
    // D26: a player on no roster this season gets an automatic no-game record.
    expect(
      parse({ participation: 'NO_GAME', game: null, evidence: roster }),
    ).toBe(true);
    expect(
      readinessIssues([
        {
          ...record,
          participation: 'NOT_ON_GAME_ROSTER',
          game: null,
          stats: null,
          evidence: roster as typeof record.evidence,
        },
      ]),
    ).toEqual([]);
  });
  it('accepts reviewed unused participation and distinguishes missing stats from zero', async () => {
    const { record } = await smallFixture();
    expect(readinessIssues([{ ...record, stats: null }])[0]!.message).toMatch(
      /statistics/,
    );
    expect(
      readinessIssues([
        { ...record, participation: 'DID_NOT_PLAY', stats: null },
      ]),
    ).toEqual([]);
  });
  it('rejects cross-week games and automatic manual evidence', async () => {
    const { manifest, record } = await smallFixture();
    expect(() => validateDataset({ ...manifest, week: 2 }, [record])).toThrow(
      /scope/,
    );
    expect(() =>
      validateDataset(manifest, [
        {
          ...record,
          evidence: { ...record.evidence, kind: 'MANUAL', reason: 'test' },
        },
      ]),
    ).toThrow(/Automatic/);
  });
  it('rejects unauthorized writes before touching D1 and limits authenticated bodies', async () => {
    const env: AppBindings = {
      DB: {} as D1Database,
      ASSETS: {} as Fetcher,
      ENVIRONMENT: 'local',
      DEMO_DATA: 'true',
      AUTH_BYPASS: 'false',
      IMPORT_TOKEN: 'a'.repeat(40),
    };
    expect(
      (await app.request('/api/imports', { method: 'POST', body: '{}' }, env))
        .status,
    ).toBe(401);
    expect(
      (
        await app.request(
          '/api/imports',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${env.IMPORT_TOKEN}`,
              'Content-Type': 'application/json',
            },
            body: ' '.repeat(66000),
          },
          env,
        )
      ).status,
    ).toBe(413);
    expect(
      (
        await app.request(
          '/api/imports',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${env.IMPORT_TOKEN}`,
              'Content-Type': 'application/json',
            },
            body: '{',
          },
          env,
        )
      ).status,
    ).toBe(400);
  });
});
