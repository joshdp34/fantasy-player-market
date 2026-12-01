-- D21: players added after initialization and position changes.
-- An addition joins the pool immediately but has no price until the next
-- published weekly settlement prices it at its position's median. The entry
-- columns are set once, by that publication.
CREATE TABLE player_additions (
  competition_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  position TEXT NOT NULL CHECK (position IN ('QB', 'RB', 'WR', 'TE')),
  requested_at INTEGER NOT NULL,
  requested_by TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  entry_period_id TEXT,
  entry_season INTEGER,
  entry_week INTEGER CHECK (entry_week BETWEEN 1 AND 18),
  PRIMARY KEY (competition_id, player_id),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id),
  FOREIGN KEY (competition_id, entry_period_id) REFERENCES market_periods(competition_id, id),
  CHECK ((entry_period_id IS NULL) = (entry_season IS NULL) AND (entry_season IS NULL) = (entry_week IS NULL))
) STRICT;
CREATE TRIGGER player_additions_no_replace BEFORE INSERT ON player_additions
WHEN EXISTS (SELECT 1 FROM player_additions WHERE competition_id = NEW.competition_id AND player_id = NEW.player_id)
BEGIN SELECT RAISE(ABORT, 'player addition already exists'); END;
CREATE TRIGGER player_additions_entry_once BEFORE UPDATE ON player_additions
WHEN OLD.entry_period_id IS NOT NULL
  OR NEW.competition_id IS NOT OLD.competition_id OR NEW.player_id IS NOT OLD.player_id
  OR NEW.position IS NOT OLD.position OR NEW.requested_at IS NOT OLD.requested_at
  OR NEW.requested_by IS NOT OLD.requested_by OR NEW.reason IS NOT OLD.reason
BEGIN SELECT RAISE(ABORT, 'player addition is immutable once requested or entered'); END;
CREATE TRIGGER player_additions_no_delete BEFORE DELETE ON player_additions
BEGIN SELECT RAISE(ABORT, 'player additions are retained for audit'); END;

-- A position change takes effect from the first settled game where the frozen
-- import lists the player at the new position. Earlier history is unchanged.
CREATE TABLE competition_player_positions (
  competition_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  position TEXT NOT NULL CHECK (position IN ('QB', 'RB', 'WR', 'TE')),
  season INTEGER NOT NULL,
  week INTEGER NOT NULL CHECK (week BETWEEN 1 AND 18),
  import_id TEXT NOT NULL REFERENCES data_imports(id),
  price_version_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (competition_id, player_id, season, week),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id),
  FOREIGN KEY (competition_id, price_version_id) REFERENCES price_versions(competition_id, id)
) STRICT;
CREATE TRIGGER competition_player_positions_no_replace BEFORE INSERT ON competition_player_positions
WHEN EXISTS (SELECT 1 FROM competition_player_positions WHERE competition_id = NEW.competition_id AND player_id = NEW.player_id AND season = NEW.season AND week = NEW.week)
BEGIN SELECT RAISE(ABORT, 'position change already recorded'); END;
CREATE TRIGGER competition_player_positions_no_update BEFORE UPDATE ON competition_player_positions
BEGIN SELECT RAISE(ABORT, 'position history is immutable'); END;
CREATE TRIGGER competition_player_positions_no_delete BEFORE DELETE ON competition_player_positions
BEGIN SELECT RAISE(ABORT, 'position history is immutable'); END;
