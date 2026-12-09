import { AuthError } from '../auth/security';
import { readStoredJson } from '../db/parts';
import { latestSchedule, weekSchedule } from './schedule';
import { settlementPreview } from './service';
import { isCurrentWeek, previousSeasonFinalWeek } from './initialize';
import { asLeague, importSchemaSql, type League } from './league';

/**
 * Administrator reads for the initialization and settlement screens. They
 * describe stored inputs and previews; preparation and publication repeat
 * every check themselves.
 */
export async function initializationInputs(
  db: D1Database,
  competitionId: string,
) {
  const competition = await db
    .prepare(
      `SELECT c.status,c.league,c.final_week AS finalWeek,c.season,c.starts_at AS startsAt,c.ends_at AS endsAt,
      (SELECT 1 FROM market_initializations i WHERE i.competition_id=c.id) AS initialized FROM competitions c WHERE c.id=?`,
    )
    .bind(competitionId)
    .first<{
      status: string;
      league: string;
      finalWeek: number;
      season: number;
      startsAt: number;
      endsAt: number;
      initialized: number | null;
    }>();
  if (!competition)
    throw new AuthError(404, 'NOT_FOUND', 'Competition not found.');
  const league = asLeague(competition.league);
  const [pool, imports, previews] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT p.id AS playerId,p.display_name AS name,p.position,p.team,p.status='RELEASED' AS released FROM competition_players cp JOIN players p ON p.id=cp.player_id
        WHERE cp.competition_id=? ORDER BY p.position,p.display_name,p.id`,
      )
      .bind(competitionId),
    // The newest complete revision of each week of the preceding season and,
    // for a mid-season opening (D24), of the current season.
    db
      .prepare(
        `SELECT di.id,json_extract(di.manifest_json,'$.season') AS season,json_extract(di.manifest_json,'$.week') AS week,json_extract(di.manifest_json,'$.mode') AS mode,di.retrieved_at AS retrievedAt,di.row_count AS rowCount
        FROM data_imports di WHERE di.status='COMPLETE' AND di.schema_version=${importSchemaSql('?')}
        AND json_extract(di.manifest_json,'$.season') IN (?,?) AND json_extract(di.manifest_json,'$.week') BETWEEN 1 AND 30
        AND di.id=(SELECT newer.id FROM data_imports newer WHERE newer.status='COMPLETE' AND newer.schema_version=di.schema_version
          AND json_extract(newer.manifest_json,'$.season')=json_extract(di.manifest_json,'$.season')
          AND json_extract(newer.manifest_json,'$.week')=json_extract(di.manifest_json,'$.week')
          ORDER BY newer.retrieved_at DESC,newer.id DESC LIMIT 1)
        ORDER BY season,week`,
      )
      .bind(league, competition.season - 1, competition.season),
    db
      .prepare(
        `SELECT id,json_extract(result_json,'$.request.week') AS week,json_extract(result_json,'$.cutoff') AS cutoff,
        json_extract(result_json,'$.playerCount') AS playerCount FROM initialization_previews WHERE competition_id=? ORDER BY rowid DESC LIMIT 10`,
      )
      .bind(competitionId),
  ]);
  return {
    competition: {
      status: competition.status,
      season: competition.season,
      startsAt: competition.startsAt,
      endsAt: competition.endsAt,
      initialized: competition.initialized === 1,
    },
    historySeason: competition.season - 1,
    league,
    finalWeek: competition.finalWeek,
    // Weeks of the previous regular season that initialization needs (D24),
    // or null until that season's schedule is stored.
    historyWeeks: await previousSeasonFinalWeek(db, {
      league,
      season: competition.season,
    }).catch((error: unknown) => {
      if (error instanceof AuthError) return null;
      throw error;
    }),
    pool: pool!.results,
    imports: imports!.results,
    weeks: await openingWeeks(
      db,
      league,
      competition.season,
      competition.endsAt,
      competition.finalWeek,
    ),
    previews: previews!.results,
  };
}

/** Weeks whose cutoff is still ahead, and the current locked week (D27). */
async function openingWeeks(
  db: D1Database,
  league: League,
  season: number,
  endsAt: number,
  finalWeek: number,
) {
  let schedule;
  try {
    schedule = await latestSchedule(db, season, league);
  } catch (error) {
    if (error instanceof AuthError) return [];
    throw error;
  }
  const now = Date.now(),
    weeks: { week: number; cutoff: number; locked: boolean }[] = [];
  for (let week = 1; week <= finalWeek; week++) {
    try {
      const { cutoff } = weekSchedule(schedule.data, week);
      // D27: the current week can open locked, after its cutoff.
      if (
        cutoff < endsAt &&
        (cutoff > now || isCurrentWeek(schedule.data, week, now, finalWeek))
      )
        weeks.push({ week, cutoff, locked: cutoff <= now });
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
    }
  }
  return weeks;
}

interface StoredInitialization {
  snapshot: {
    snapshotId: string;
    positionalMedians: {
      position: string;
      performanceRating: number;
      cohort: unknown[];
    }[];
    prices: {
      playerId: string;
      position: string;
      finalPriceCents: number;
      observations: unknown[];
    }[];
  };
  request: {
    week: number;
    noHistory: { playerId: string; reference: string; reason: string }[];
  };
  cutoff: number;
  expires: number;
}

/** A stored initialization preview, summarized for review. */
export async function initializationPreview(
  db: D1Database,
  competitionId: string,
  previewId: string,
) {
  const row = await db
    .prepare(
      `SELECT v.result_json,(SELECT json_extract(i.body_json,'$.snapshot.snapshotId') FROM market_initializations i WHERE i.competition_id=v.competition_id) AS published
      FROM initialization_previews v WHERE v.competition_id=? AND v.id=?`,
    )
    .bind(competitionId, previewId)
    .first<{ result_json: string; published: string | null }>();
  if (!row)
    throw new AuthError(404, 'NOT_FOUND', 'Initialization preview not found.');
  const result = await readStoredJson<StoredInitialization>(
    db,
    'INITIALIZATION_PREVIEW',
    previewId,
    row.result_json,
  );
  const names = await playerNames(db, competitionId);
  return {
    id: previewId,
    published: row.published === previewId,
    otherPublished: row.published !== null && row.published !== previewId,
    week: result.request.week,
    cutoff: result.cutoff,
    expires: result.expires,
    noHistory: result.request.noHistory,
    positionalMedians: result.snapshot.positionalMedians.map((m) => ({
      position: m.position,
      performanceRating: m.performanceRating,
      cohortSize: m.cohort.length,
    })),
    prices: result.snapshot.prices.map((p) => ({
      playerId: p.playerId,
      name: names.get(p.playerId) ?? p.playerId,
      position: p.position,
      finalPriceCents: p.finalPriceCents,
      observations: p.observations.length,
    })),
  };
}

/** A settlement preview with the names the review screen shows. */
export async function settlementReview(
  db: D1Database,
  competitionId: string,
  previewId: string,
) {
  const preview = await settlementPreview(db, competitionId, previewId);
  const [names, members] = await Promise.all([
    playerNames(db, competitionId),
    db
      .prepare(
        'SELECT m.user_id AS userId,u.username FROM competition_members m JOIN users u ON u.id=m.user_id WHERE m.competition_id=?',
      )
      .bind(competitionId)
      .all<{ userId: string; username: string | null }>(),
  ]);
  return {
    ...preview,
    players: Object.fromEntries(names),
    usernames: Object.fromEntries(
      members.results.map((m) => [m.userId, m.username]),
    ),
  };
}

async function playerNames(db: D1Database, competitionId: string) {
  const rows = await db
    .prepare(
      'SELECT p.id,p.display_name AS name FROM competition_players cp JOIN players p ON p.id=cp.player_id WHERE cp.competition_id=?',
    )
    .bind(competitionId)
    .all<{ id: string; name: string }>();
  return new Map(rows.results.map((r) => [r.id, r.name]));
}
