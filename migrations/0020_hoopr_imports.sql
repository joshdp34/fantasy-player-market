-- D33: basketball imports and schedules beside the NFL ones.
--
-- A schedule snapshot belongs to one league. NFL season 2027 and NCAAM season
-- 2027 (the 2026-27 college season) are different calendars, so every read of
-- the latest schedule filters by league as well as season. Existing snapshots
-- are NFL.
ALTER TABLE schedule_snapshots ADD COLUMN league TEXT NOT NULL DEFAULT 'NFL';
CREATE TRIGGER schedule_league_known BEFORE INSERT ON schedule_snapshots
WHEN NOT EXISTS (SELECT 1 FROM leagues WHERE league = NEW.league)
BEGIN SELECT RAISE(ABORT, 'schedule league is unknown'); END;
DROP INDEX schedule_latest;
CREATE INDEX schedule_latest ON schedule_snapshots(league, season, retrieved_at DESC, id);

-- fpm-hoopr-v1 imports complete under the same rules as fpm-nflverse-v1: a
-- receipt, every chunk in the manifest and one record per counted player.
CREATE TRIGGER import_hoopr_complete_guard BEFORE UPDATE OF status ON data_imports
WHEN NEW.status = 'COMPLETE' AND NEW.schema_version = 'fpm-hoopr-v1'
BEGIN
  SELECT RAISE(ABORT, 'import receipt missing') WHERE NOT EXISTS (SELECT 1 FROM import_receipts WHERE import_id = NEW.id);
  SELECT RAISE(ABORT, 'import chunks missing') WHERE
    (SELECT COUNT(*) FROM import_chunks WHERE import_id = NEW.id) <> json_array_length(NEW.manifest_json, '$.chunks');
  SELECT RAISE(ABORT, 'import records missing') WHERE
    (SELECT COUNT(*) FROM import_records WHERE import_id = NEW.id) <> NEW.row_count;
END;
