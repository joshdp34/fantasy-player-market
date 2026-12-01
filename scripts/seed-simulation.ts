/**
 * Local only (D29). Opens a draft competition at the current week, which is
 * already locked, and adds simulated users who bought players after the
 * previous week's results and before this week's kickoff.
 *
 * Simulated user k (0-based) spends (100 - k)% of their cash on the
 * best-value players (opening performance rating per dollar) and the rest on
 * random players. Users take their turns in random order. Their memberships
 * and trades are dated between the previous week's Tuesday and this week's
 * cutoff, so the week's rankings include them.
 *
 * Stop the development server first. Usage:
 *   node scripts/run-ts.mjs scripts/seed-simulation.ts --competition <id>
 *     [--users 100] [--seed 2026]
 */
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { hash } from '../src/worker/auth/security';
import { initializationInputs } from '../src/worker/settlement/review';
import {
  prepareInitialization,
  publishInitialization,
} from '../src/worker/settlement/initialize';
import {
  followingTuesday,
  latestSchedule,
  weekSchedule,
} from '../src/worker/settlement/schedule';
import { readTradingState } from '../src/worker/trading/repository';
import { evaluateTrade } from '../src/worker/trading/rules';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1] ?? '');
const competitionId = args.get('competition');
const userCount = Number(args.get('users') ?? 100);
const seed = Number(args.get('seed') ?? 2026);
if (!competitionId) throw new Error('Pass --competition <id>.');
if (!Number.isInteger(userCount) || userCount < 1 || userCount > 100)
  throw new Error('--users must be 1 to 100.');

let rngState = seed >>> 0;
function random() {
  rngState = (rngState + 0x6d2b79f5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(list: readonly T[]) =>
  list[Math.floor(random() * list.length)]!;
function shuffle<T>(list: T[]) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}
// Fictional names.
const FIRST = [
  'Avery',
  'Blake',
  'Casey',
  'Dana',
  'Elliot',
  'Finley',
  'Gray',
  'Harper',
  'Indy',
  'Jordan',
  'Kendall',
  'Logan',
  'Morgan',
  'Noel',
  'Oakley',
  'Parker',
  'Quinn',
  'Riley',
  'Sage',
  'Taylor',
  'Val',
  'Wren',
  'Yael',
  'Zion',
  'Ari',
  'Bowie',
  'Cruz',
  'Devon',
  'Ember',
  'Frankie',
  'Hollis',
  'Jules',
  'Kai',
  'Lane',
  'Marlow',
  'Nico',
  'Remy',
  'Shay',
];
const LAST = [
  'Ashford',
  'Brightwater',
  'Calloway',
  'Dunmore',
  'Everly',
  'Fairbanks',
  'Greystone',
  'Hollowell',
  'Ivers',
  'Jessup',
  'Kingsley',
  'Larkin',
  'Merriweather',
  'Northcott',
  'Oakhurst',
  'Pemberton',
  'Quill',
  'Rowntree',
  'Stanhope',
  'Thornbury',
  'Underhill',
  'Vance',
  'Whitlock',
  'Yardley',
  'Zeller',
  'Ambrose',
  'Barlow',
  'Cobb',
  'Delacroix',
  'Ellison',
];

async function main() {
  const runtime = new Miniflare({
    ...convertV4MiniflareOptions({
      name: 'fpm-seed',
      modules: true,
      script: 'export default { fetch() { return new Response("seed"); } }',
      compatibilityDate: '2026-11-24',
      d1Databases: { DB: 'local-fpm-db' },
    }),
    resourcePersistencePath: resolve('.wrangler/state/v3'),
    enableDevRegistry: false,
    telemetry: { enabled: false },
  });
  try {
    await run((await runtime.getD1Database('DB')) as unknown as D1Database);
  } finally {
    await runtime.dispose();
  }
}

async function run(db: D1Database) {
  const competition = await db
    .prepare('SELECT season,status FROM competitions WHERE id=?')
    .bind(competitionId)
    .first<{ season: number; status: string }>();
  if (!competition) throw new Error('Competition not found.');
  if (await db.prepare('SELECT 1 FROM users WHERE is_sim=1 LIMIT 1').first())
    throw new Error('Simulated users already exist.');
  const admin = await db
    .prepare("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1")
    .first<{ id: string }>();
  if (!admin) throw new Error('No administrator.');

  // 1. Open at the current week through the real initialization (D27).
  if (competition.status === 'DRAFT') {
    const inputs = await initializationInputs(db, competitionId!);
    const current = inputs.weeks.find((w) => w.locked);
    if (!current) throw new Error('No locked current week to open at.');
    const preview = await prepareInitialization(db, competitionId!, {
      week: current.week,
      historyImportIds: inputs.imports
        .filter(
          (i) =>
            i.season === competition.season - 1 ||
            (i.season === competition.season && Number(i.week) < current.week),
        )
        .map((i) => String(i.id)),
      noHistory: [],
    });
    await publishInitialization(
      db,
      competitionId!,
      preview.id,
      admin.id,
      `Opened at week ${current.week} for the season`,
    );
    console.log(`Opened the market at week ${current.week}.`);
  }
  const period = await db
    .prepare(
      `SELECT p.id,p.week,p.opens_at AS opensAt,p.closes_at AS closesAt,c.active_price_version_id AS versionId,
      s.maximum_shares_per_player AS maxShares,s.maximum_concentration AS maxConcentration
      FROM competitions c JOIN market_periods p ON p.id=c.current_period_id
      JOIN competition_settings s ON s.competition_id=c.id AND s.version=p.settings_version WHERE c.id=?`,
    )
    .bind(competitionId)
    .first<{
      id: string;
      week: number;
      opensAt: number;
      closesAt: number;
      versionId: string;
      maxShares: number;
      maxConcentration: number;
    }>();
  if (!period) throw new Error('The market has no current week.');

  // 2. Dates: from the Tuesday after the previous week's cutoff until an hour
  // before this week's cutoff, and never after the period's opening time.
  const schedule = await latestSchedule(db, competition.season);
  const start = followingTuesday(
    weekSchedule(schedule.data, period.week - 1).cutoff,
  );
  const end = Math.min(period.closesAt - 3600000, period.opensAt);
  if (end <= start) throw new Error('No time window for simulated purchases.');

  const players = (
    await db
      .prepare(
        `SELECT mp.player_id AS playerId,p.display_name AS name,mp.final_price_cents AS price,mp.performance_rating AS rating
        FROM market_prices mp JOIN competition_players cp ON cp.competition_id=mp.competition_id AND cp.player_id=mp.player_id AND cp.is_tradeable=1 AND cp.buy_enabled=1
        JOIN players p ON p.id=mp.player_id AND p.status<>'RELEASED' WHERE mp.competition_id=? AND mp.price_version_id=?`,
      )
      .bind(competitionId, period.versionId)
      .all<{ playerId: string; name: string; price: number; rating: number }>()
  ).results;
  const ranked = [...players].sort(
    (a, b) =>
      b.rating / b.price - a.rating / a.price ||
      a.playerId.localeCompare(b.playerId),
  );

  // 3. Simulated users.
  const used = new Set<string>();
  const users = Array.from({ length: userCount }, (_, k) => {
    let first: string, last: string, username: string;
    do {
      first = pick(FIRST);
      last = pick(LAST);
      username = `${first}${last}`.slice(0, 17) + String(k).padStart(2, '0');
    } while (used.has(username.toLowerCase()));
    used.add(username.toLowerCase());
    return {
      k,
      id: `sim-${String(k).padStart(3, '0')}`,
      name: `${first} ${last}`,
      username,
    };
  });
  for (const u of users)
    await db
      .prepare(
        "INSERT INTO users(id,email,display_name,username,oauth_provider,oauth_subject,is_sim) VALUES(?,?,?,?,'sim',?,1)",
      )
      .bind(u.id, `${u.id}@sim.invalid`, u.name, u.username, u.id)
      .run();

  // 4. Turns in random order, spread across the window.
  const order = shuffle([...users]);
  const step = Math.floor((end - start) / order.length);
  let totalTrades = 0;
  for (const [turn, user] of order.entries()) {
    let at = start + turn * step;
    await db
      .prepare(
        `INSERT INTO competition_members(id,competition_id,user_id,settings_version,starting_cash_cents,joined_at)
        SELECT ?,q.competition_id,?,q.settings_version,q.starting_cash_cents,? FROM starting_cash_quotes q
        WHERE q.competition_id=? AND q.starting_cash_cents IS NOT NULL`,
      )
      .bind(crypto.randomUUID(), user.id, at, competitionId)
      .run();
    const member = await db
      .prepare(
        'SELECT starting_cash_cents AS cash FROM competition_members WHERE competition_id=? AND user_id=?',
      )
      .bind(competitionId, user.id)
      .first<{ cash: number }>();
    if (!member) throw new Error(`Membership failed for ${user.id}.`);
    const total = member.cash;
    const held = new Map<string, number>();
    let cash = total;
    const cap = (price: number) =>
      Math.min(
        period.maxShares,
        Math.floor((total * period.maxConcentration) / price),
      );
    const room = (p: { playerId: string; price: number }, budget: number) =>
      Math.max(
        0,
        Math.min(
          cap(p.price) - (held.get(p.playerId) ?? 0),
          Math.floor(budget / p.price),
        ),
      );
    const buy = async (playerId: string, quantity: number) => {
      at += 1000;
      const snapshot = await readTradingState(
        db,
        { competitionId: competitionId!, userId: user.id },
        playerId,
      );
      // The week is locked now; evaluate as if it were still open at `at`.
      const state = {
        ...snapshot!.state,
        periodStatus: 'OPEN',
        opensAt: 0,
        scheduleExpiresAt: null,
      };
      for (let q = quantity; q > 0; q--) {
        const input = {
          side: 'BUY' as const,
          playerId,
          priceVersionId: period.versionId,
          quantity: q,
        };
        const result = evaluateTrade(state, input, at);
        if (!result.allowed) continue;
        const id = crypto.randomUUID();
        await db.batch([
          db
            .prepare(
              `INSERT INTO trades(id,competition_id,market_period_id,user_id,player_id,price_version_id,trade_type,quantity,price_per_share_cents,
              total_amount_cents,cost_basis_delta_cents,idempotency_key,request_fingerprint,response_json,created_at) VALUES(?,?,?,?,?,?,'BUY',?,?,?,?,?,?,?,?)`,
            )
            .bind(
              id,
              competitionId,
              period.id,
              user.id,
              playerId,
              period.versionId,
              q,
              result.priceCents,
              result.amountCents,
              result.basisDeltaCents,
              `sim:${id}`,
              await hash(
                JSON.stringify(['BUY', playerId, period.versionId, q]),
              ),
              JSON.stringify({
                ...result,
                tradeId: id,
                executedAt: at,
                simulated: true,
              }),
              at,
            ),
          db
            .prepare(
              `INSERT INTO holdings(competition_id,user_id,player_id,quantity,total_cost_basis_cents,updated_at) VALUES(?,?,?,?,?,?)
              ON CONFLICT(competition_id,user_id,player_id) DO UPDATE SET quantity=excluded.quantity,total_cost_basis_cents=excluded.total_cost_basis_cents,updated_at=excluded.updated_at`,
            )
            .bind(
              competitionId,
              user.id,
              playerId,
              result.resultingQuantity,
              result.resultingBasisCents,
              at,
            ),
          db
            .prepare(
              "INSERT INTO cash_ledger(id,competition_id,user_id,entry_type,trade_id,amount_cents,created_at) VALUES(?,?,?,'TRADE',?,?,?)",
            )
            .bind(
              `trade:${id}`,
              competitionId,
              user.id,
              id,
              -result.amountCents!,
              at,
            ),
        ]);
        held.set(playerId, (held.get(playerId) ?? 0) + q);
        cash -= result.amountCents!;
        totalTrades++;
        return;
      }
    };
    let budget = Math.floor((total * (100 - user.k)) / 100);
    for (const p of ranked) {
      const q = room(p, budget);
      if (q > 0) {
        const before = cash;
        await buy(p.playerId, q);
        budget -= before - cash;
      }
    }
    for (;;) {
      const open = players.filter((p) => room(p, cash) > 0);
      if (!open.length) break;
      const p = pick(open);
      await buy(p.playerId, 1 + Math.floor(random() * room(p, cash)));
    }
  }
  console.log(
    `Added ${users.length} simulated users with ${totalTrades} purchases in week ${period.week}.`,
  );
}

await main();
