import { afterEach, beforeEach, expect, it } from 'vitest';
import { tradingDatabase } from '../helpers/trading-database';
import {
  claimSettlementLease,
  renewSettlementLease,
  releaseSettlementLease,
  leasedSettlementBatch,
} from '../../src/worker/settlement/lease';

let fixture: Awaited<ReturnType<typeof tradingDatabase>>;
beforeEach(async () => {
  fixture = await tradingDatabase();
  await fixture.run("UPDATE market_periods SET status='LOCKED' WHERE id='p-a'");
});
afterEach(async () => {
  await fixture?.close();
});
const claim = () => claimSettlementLease(fixture.db, 'a', 'p-a');
const audit = (id: string) =>
  fixture.db
    .prepare(
      "INSERT INTO audit_logs(id,competition_id,action,reason) VALUES(?,'a','LEASE_TEST','Disposable settlement test')",
    )
    .bind(id);

it('allows one worker to claim a period under concurrent delivery', async () => {
  const results = await Promise.allSettled([claim(), claim(), claim()]);
  expect(
    results.filter((result) => result.status === 'fulfilled'),
  ).toHaveLength(1);
  expect(
    await fixture.first('SELECT generation FROM settlement_leases'),
  ).toEqual({ generation: 1 });
});
it('rejects open periods and competition mismatches', async () => {
  await expect(
    claimSettlementLease(fixture.db, 'b', 'p-b'),
  ).rejects.toMatchObject({ code: 'SETTLEMENT_BUSY' });
  await expect(
    claimSettlementLease(fixture.db, 'b', 'p-a'),
  ).rejects.toMatchObject({ code: 'SETTLEMENT_BUSY' });
});
it('takes over an expired lease and fences the old worker from writes, renewal and release', async () => {
  const old = await claim();
  await fixture.run('UPDATE settlement_leases SET expires_at=1');
  const current = await claim();
  expect(current.generation).toBe(old.generation + 1);
  expect(current.ownerToken).not.toBe(old.ownerToken);
  await expect(renewSettlementLease(fixture.db, old)).rejects.toMatchObject({
    code: 'SETTLEMENT_LEASE_LOST',
  });
  await expect(
    leasedSettlementBatch(fixture.db, old, [audit('old')]),
  ).rejects.toThrow('settlement_lease_current');
  await releaseSettlementLease(fixture.db, old);
  await leasedSettlementBatch(fixture.db, current, [audit('current')]);
  expect(await fixture.first('SELECT id FROM audit_logs')).toEqual({
    id: 'current',
  });
  expect(
    await fixture.first('SELECT COUNT(*) AS n FROM settlement_write_guards'),
  ).toEqual({ n: 0 });
});
it('renews a live lease and makes a released lease unusable', async () => {
  const lease = await claim();
  const renewed = await renewSettlementLease(fixture.db, lease);
  expect(renewed.expiresAt).toBeGreaterThanOrEqual(lease.expiresAt);
  await releaseSettlementLease(fixture.db, renewed);
  await expect(
    leasedSettlementBatch(fixture.db, renewed, [audit('released')]),
  ).rejects.toThrow('settlement_lease_current');
  expect((await claim()).generation).toBe(lease.generation + 1);
});
it('rolls back staged writes if any statement fails', async () => {
  const lease = await claim();
  await expect(
    leasedSettlementBatch(fixture.db, lease, [
      audit('duplicate'),
      audit('duplicate'),
    ]),
  ).rejects.toThrow();
  expect(await fixture.first('SELECT COUNT(*) AS n FROM audit_logs')).toEqual({
    n: 0,
  });
  expect(
    await fixture.first('SELECT COUNT(*) AS n FROM settlement_write_guards'),
  ).toEqual({ n: 0 });
  await leasedSettlementBatch(fixture.db, lease, [audit('retry')]);
  expect(await fixture.first('SELECT id FROM audit_logs')).toEqual({
    id: 'retry',
  });
});
it('rejects a worker whose market was paused after it claimed the lease', async () => {
  const lease = await claim();
  await fixture.run("UPDATE market_periods SET status='PAUSED' WHERE id='p-a'");
  await expect(
    leasedSettlementBatch(fixture.db, lease, [audit('paused')]),
  ).rejects.toThrow('settlement_lease_current');
  expect(await fixture.first('SELECT COUNT(*) AS n FROM audit_logs')).toEqual({
    n: 0,
  });
});
