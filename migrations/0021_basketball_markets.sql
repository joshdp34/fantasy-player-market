-- D33 phase 6: basketball markets.
--
-- player_game_stats gains the minutes of a basketball box score row. The pool
-- threshold (D33 item 5) counts games played and averages their minutes.
-- NFL rows leave it empty.
--
-- market_initializations loses its week 1 to 18 check. A trigger takes the
-- last allowed opening week from the competition's final_week, as migration
-- 0019 did for additions and positions. The table is rebuilt the same way.
PRAGMA defer_foreign_keys = on;

ALTER TABLE player_game_stats ADD COLUMN minutes INTEGER CHECK (minutes IS NULL OR minutes >= 0);

CREATE TABLE market_initializations_copy AS SELECT rowid AS copy_rowid, * FROM market_initializations;
DROP TABLE market_initializations;
CREATE TABLE market_initializations (
  competition_id TEXT PRIMARY KEY NOT NULL REFERENCES competitions(id),
  settings_version INTEGER NOT NULL,
  first_week INTEGER NOT NULL CHECK (first_week >= 1),
  body_json TEXT NOT NULL CHECK (json_valid(body_json)),
  FOREIGN KEY (competition_id, settings_version) REFERENCES competition_settings(competition_id, version)
) STRICT;
INSERT INTO market_initializations (rowid, competition_id, settings_version, first_week, body_json)
SELECT copy_rowid, competition_id, settings_version, first_week, body_json
FROM market_initializations_copy ORDER BY copy_rowid;
DROP TABLE market_initializations_copy;

CREATE TRIGGER initialization_no_replace BEFORE INSERT ON market_initializations
WHEN EXISTS (SELECT 1 FROM market_initializations WHERE competition_id = NEW.competition_id)
BEGIN SELECT RAISE(ABORT, 'market already initialized'); END;
CREATE TRIGGER initialization_first_week BEFORE INSERT ON market_initializations
WHEN NEW.first_week > (SELECT final_week FROM competitions WHERE id = NEW.competition_id)
BEGIN SELECT RAISE(ABORT, 'opening week is after the competition''s final week'); END;
CREATE TRIGGER initialization_no_update BEFORE UPDATE ON market_initializations
BEGIN SELECT RAISE(ABORT, 'initialization is immutable'); END;
CREATE TRIGGER initialization_no_delete BEFORE DELETE ON market_initializations
BEGIN SELECT RAISE(ABORT, 'initialization is immutable'); END;
