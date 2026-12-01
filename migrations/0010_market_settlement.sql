CREATE TABLE schedule_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  season INTEGER NOT NULL,
  retrieved_at INTEGER NOT NULL,
  body_json TEXT NOT NULL CHECK(json_valid(body_json))
) STRICT;
CREATE INDEX schedule_latest ON schedule_snapshots(season,retrieved_at DESC,id);
CREATE TRIGGER schedule_no_replace BEFORE INSERT ON schedule_snapshots WHEN EXISTS(SELECT 1 FROM schedule_snapshots WHERE id=NEW.id)
BEGIN SELECT RAISE(ABORT,'schedule snapshot already exists'); END;
CREATE TRIGGER schedule_no_update BEFORE UPDATE ON schedule_snapshots BEGIN SELECT RAISE(ABORT,'schedule snapshots are immutable'); END;
CREATE TRIGGER schedule_no_delete BEFORE DELETE ON schedule_snapshots BEGIN SELECT RAISE(ABORT,'schedule snapshots are immutable'); END;

CREATE TABLE market_initializations (
  competition_id TEXT PRIMARY KEY NOT NULL REFERENCES competitions(id),
  settings_version INTEGER NOT NULL,
  first_week INTEGER NOT NULL CHECK(first_week BETWEEN 1 AND 18),
  body_json TEXT NOT NULL CHECK(json_valid(body_json)),
  FOREIGN KEY(competition_id,settings_version) REFERENCES competition_settings(competition_id,version)
) STRICT;
CREATE TRIGGER initialization_no_replace BEFORE INSERT ON market_initializations WHEN EXISTS(SELECT 1 FROM market_initializations WHERE competition_id=NEW.competition_id)
BEGIN SELECT RAISE(ABORT,'market already initialized'); END;
CREATE TRIGGER initialization_no_update BEFORE UPDATE ON market_initializations BEGIN SELECT RAISE(ABORT,'initialization is immutable'); END;
CREATE TRIGGER initialization_no_delete BEFORE DELETE ON market_initializations BEGIN SELECT RAISE(ABORT,'initialization is immutable'); END;

CREATE TABLE settlement_inputs (
  run_id TEXT PRIMARY KEY NOT NULL REFERENCES settlement_runs(id),
  state_json TEXT NOT NULL CHECK(json_valid(state_json)),
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER settlement_inputs_no_replace BEFORE INSERT ON settlement_inputs WHEN EXISTS(SELECT 1 FROM settlement_inputs WHERE run_id=NEW.run_id)
BEGIN SELECT RAISE(ABORT,'settlement inputs already frozen'); END;
CREATE TRIGGER settlement_inputs_no_update BEFORE UPDATE ON settlement_inputs BEGIN SELECT RAISE(ABORT,'settlement inputs are immutable'); END;
CREATE TRIGGER settlement_inputs_no_delete BEFORE DELETE ON settlement_inputs BEGIN SELECT RAISE(ABORT,'settlement inputs are immutable'); END;

CREATE TABLE market_operation_guards (
  id TEXT PRIMARY KEY NOT NULL,
  passed INTEGER NOT NULL CONSTRAINT market_inputs_current CHECK(passed=1)
) STRICT;
CREATE TABLE initialization_previews (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  state_json TEXT NOT NULL CHECK(json_valid(state_json)),
  result_json TEXT NOT NULL CHECK(json_valid(result_json))
) STRICT;
CREATE TRIGGER initialization_preview_no_replace BEFORE INSERT ON initialization_previews WHEN EXISTS(SELECT 1 FROM initialization_previews WHERE id=NEW.id)
BEGIN SELECT RAISE(ABORT,'initialization preview already exists'); END;
CREATE TRIGGER initialization_preview_no_update BEFORE UPDATE ON initialization_previews BEGIN SELECT RAISE(ABORT,'initialization preview is immutable'); END;
CREATE TRIGGER initialization_preview_no_delete BEFORE DELETE ON initialization_previews BEGIN SELECT RAISE(ABORT,'initialization preview is immutable'); END;
ALTER TABLE market_periods ADD COLUMN schedule_expires_at INTEGER;
ALTER TABLE market_periods ADD COLUMN not_before INTEGER;

CREATE TRIGGER market_permitted_transition BEFORE UPDATE OF status ON market_periods
WHEN NEW.status<>OLD.status AND NOT (
  (OLD.status='DRAFT' AND NEW.status IN ('OPEN','LOCKED','PAUSED')) OR
  (OLD.status='OPEN' AND NEW.status IN ('LOCKED','PAUSED')) OR
  (OLD.status='LOCKED' AND NEW.status IN ('SETTLING','PAUSED')) OR
  (OLD.status='SETTLING' AND NEW.status IN ('COMPLETED','PAUSED')) OR
  (OLD.status='PAUSED' AND NEW.status IN ('OPEN','LOCKED','SETTLING')))
BEGIN SELECT RAISE(ABORT,'invalid market transition'); END;
CREATE TRIGGER enforced_deadline_no_extension BEFORE UPDATE OF closes_at ON market_periods
WHEN NEW.closes_at>OLD.closes_at AND (OLD.status IN ('LOCKED','SETTLING','COMPLETED') OR OLD.closes_at<=CAST(unixepoch('subsec')*1000 AS INTEGER))
BEGIN SELECT RAISE(ABORT,'enforced deadline cannot be extended'); END;
