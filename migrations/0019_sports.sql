-- D33: a second league, men's college basketball (NCAAM), beside the NFL.
--
-- leagues and league_positions hold what the database needs to know about each
-- league. src/shared/sports.ts holds the same values for the engine; a database
-- test checks that the two agree.
--
-- competition_settings keeps its rating weights in one JSON array, newest first,
-- so the number of weights is the rating window: three for the NFL and five for
-- NCAAM. The three weight columns are removed. Existing rows keep their values.
--
-- player_additions and competition_player_positions lose their QB/RB/WR/TE and
-- week 1 to 18 checks. Triggers take the allowed positions from the
-- competition's league and the last week from the competition's final_week.
--
-- SQLite cannot drop a column with a table constraint or change a CHECK in
-- place, so the three tables are rebuilt the way migration 0018 rebuilt trades:
-- rows are copied aside, the table is dropped and created again under the same
-- name, and the rows are inserted back. The deferred foreign key check counts
-- the rows that point at competition_settings while it is dropped, and the rows
-- inserted back clear that count.
PRAGMA defer_foreign_keys = on;

CREATE TABLE leagues (
  league TEXT PRIMARY KEY NOT NULL,
  sport TEXT NOT NULL,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  -- The scoring statistics and the default values for a new competition.
  scoring_json TEXT NOT NULL CHECK (json_valid(scoring_json) AND json_type(scoring_json) = 'object'),
  -- The default rating weights. Every settings version of the league has this many.
  weights_json TEXT NOT NULL CHECK (json_valid(weights_json) AND json_type(weights_json) = 'array'),
  UNIQUE (league, sport)
) STRICT;
INSERT INTO leagues (league, sport, provider, name, scoring_json, weights_json) VALUES
  ('NFL', 'football', 'nflverse', 'NFL',
    '{"passing_yards":0.04,"passing_touchdowns":4,"interceptions":-2,"rushing_yards":0.1,"rushing_touchdowns":6,"receptions":0.5,"receiving_yards":0.1,"receiving_touchdowns":6,"fumbles_lost":-2,"two_point_conversions":2}',
    '[0.5,0.3,0.2]'),
  ('NCAAM', 'basketball', 'hoopR', 'Men''s college basketball',
    '{"points":1,"rebounds":1.2,"assists":1.5,"steals":3,"blocks":3,"turnovers":-1}',
    '[0.3333333333333333,0.26666666666666666,0.2,0.13333333333333333,0.06666666666666667]');
CREATE TRIGGER leagues_no_update BEFORE UPDATE ON leagues
BEGIN SELECT RAISE(ABORT, 'leagues are fixed by migration'); END;
CREATE TRIGGER leagues_no_delete BEFORE DELETE ON leagues
BEGIN SELECT RAISE(ABORT, 'leagues are fixed by migration'); END;

CREATE TABLE league_positions (
  league TEXT NOT NULL REFERENCES leagues(league),
  position TEXT NOT NULL,
  PRIMARY KEY (league, position)
) STRICT;
INSERT INTO league_positions (league, position) VALUES
  ('NFL', 'QB'), ('NFL', 'RB'), ('NFL', 'WR'), ('NFL', 'TE'),
  ('NCAAM', 'G'), ('NCAAM', 'F'), ('NCAAM', 'C');
CREATE TRIGGER league_positions_no_update BEFORE UPDATE ON league_positions
BEGIN SELECT RAISE(ABORT, 'league positions are fixed by migration'); END;
CREATE TRIGGER league_positions_no_delete BEFORE DELETE ON league_positions
BEGIN SELECT RAISE(ABORT, 'league positions are fixed by migration'); END;

-- A competition belongs to one known league for its whole life. Its last
-- regular-season week comes from data: 18 for the NFL, and the week holding
-- the last conference games for NCAAM (D33 item 4).
ALTER TABLE competitions ADD COLUMN final_week INTEGER NOT NULL DEFAULT 18 CHECK (final_week BETWEEN 1 AND 30);
CREATE TRIGGER competition_league_known BEFORE INSERT ON competitions
WHEN NOT EXISTS (SELECT 1 FROM leagues WHERE league = NEW.league AND sport = NEW.sport)
BEGIN SELECT RAISE(ABORT, 'competition league and sport must be a known pair'); END;
CREATE TRIGGER competition_league_fixed BEFORE UPDATE OF league, sport ON competitions
WHEN NEW.league IS NOT OLD.league OR NEW.sport IS NOT OLD.sport
BEGIN SELECT RAISE(ABORT, 'competition league is fixed'); END;
CREATE TRIGGER competition_final_week_settled BEFORE UPDATE OF final_week ON competitions
WHEN NEW.final_week < (
  SELECT MAX(week) FROM market_periods WHERE competition_id = NEW.id AND season = NEW.season
)
BEGIN SELECT RAISE(ABORT, 'final week cannot precede an existing period'); END;

-- Basketball statistics, keyed by the league's scoring names. Football rows
-- keep the named columns and leave this null.
ALTER TABLE player_game_stats ADD COLUMN stats_json TEXT
  CHECK (stats_json IS NULL OR (json_valid(stats_json) AND json_type(stats_json) = 'object'));

-- competition_settings
CREATE TABLE competition_settings_copy AS SELECT rowid AS copy_rowid, * FROM competition_settings;
DROP TABLE competition_settings;

CREATE TABLE competition_settings (
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  version INTEGER NOT NULL CHECK (version > 0),
  starting_cash_cents INTEGER NOT NULL DEFAULT 1000000 CHECK (starting_cash_cents BETWEEN 1 AND 9007199254740991),
  -- Newest first. Values, count and sum are checked by competition_settings_sport.
  performance_weights_json TEXT NOT NULL DEFAULT '[0.5,0.3,0.2]'
    CHECK (json_valid(performance_weights_json) AND json_type(performance_weights_json) = 'array'
      AND json_array_length(performance_weights_json) BETWEEN 1 AND 10),
  base_price_cents INTEGER NOT NULL DEFAULT 1000,
  performance_multiplier REAL NOT NULL DEFAULT 3,
  smoothing_alpha REAL NOT NULL DEFAULT 0.25,
  demand_lambda REAL NOT NULL DEFAULT 0.20,
  liquidity_parameter INTEGER NOT NULL DEFAULT 200 CHECK (liquidity_parameter > 0),
  maximum_weekly_change REAL NOT NULL DEFAULT 0.15 CHECK (maximum_weekly_change >= 0),
  minimum_price_cents INTEGER NOT NULL DEFAULT 500 CHECK (minimum_price_cents > 0),
  maximum_price_cents INTEGER NOT NULL DEFAULT 20000 CHECK (maximum_price_cents >= minimum_price_cents),
  maximum_shares_per_player INTEGER NOT NULL DEFAULT 50 CHECK (maximum_shares_per_player > 0),
  maximum_concentration REAL NOT NULL DEFAULT 0.20 CHECK (maximum_concentration > 0 AND maximum_concentration <= 1),
  transaction_fee_rate REAL NOT NULL DEFAULT 0 CHECK (transaction_fee_rate = 0),
  fantasy_scoring_json TEXT NOT NULL DEFAULT '{"passing_yards":0.04,"passing_touchdowns":4,"interceptions":-2,"rushing_yards":0.1,"rushing_touchdowns":6,"receptions":0.5,"receiving_yards":0.1,"receiving_touchdowns":6,"fumbles_lost":-2,"two_point_conversions":2}'
    CHECK (json_valid(fantasy_scoring_json) AND json_type(fantasy_scoring_json) = 'object'),
  formula_version TEXT NOT NULL DEFAULT 'fpm-v1',
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  starting_cash_percentile_bp INTEGER NOT NULL DEFAULT 2500 CHECK (starting_cash_percentile_bp BETWEEN 1 AND 10000),
  starting_cash_minimum_population INTEGER NOT NULL DEFAULT 50 CHECK (starting_cash_minimum_population >= 1),
  PRIMARY KEY (competition_id, version)
) STRICT;

INSERT INTO competition_settings (rowid, competition_id, version, starting_cash_cents, performance_weights_json,
  base_price_cents, performance_multiplier, smoothing_alpha, demand_lambda, liquidity_parameter, maximum_weekly_change,
  minimum_price_cents, maximum_price_cents, maximum_shares_per_player, maximum_concentration, transaction_fee_rate,
  fantasy_scoring_json, formula_version, created_at, starting_cash_percentile_bp, starting_cash_minimum_population)
SELECT copy_rowid, competition_id, version, starting_cash_cents,
  json_array(performance_weight_1, performance_weight_2, performance_weight_3),
  base_price_cents, performance_multiplier, smoothing_alpha, demand_lambda, liquidity_parameter, maximum_weekly_change,
  minimum_price_cents, maximum_price_cents, maximum_shares_per_player, maximum_concentration, transaction_fee_rate,
  fantasy_scoring_json, formula_version, created_at, starting_cash_percentile_bp, starting_cash_minimum_population
FROM competition_settings_copy ORDER BY copy_rowid;
DROP TABLE competition_settings_copy;

CREATE TRIGGER competition_settings_no_replace BEFORE INSERT ON competition_settings
WHEN EXISTS (SELECT 1 FROM competition_settings WHERE competition_id = NEW.competition_id AND version = NEW.version)
BEGIN SELECT RAISE(ABORT, 'competition_settings is append-only'); END;
CREATE TRIGGER competition_settings_no_update BEFORE UPDATE ON competition_settings
BEGIN SELECT RAISE(ABORT, 'competition_settings is append-only'); END;
CREATE TRIGGER competition_settings_no_delete BEFORE DELETE ON competition_settings
BEGIN SELECT RAISE(ABORT, 'competition_settings is append-only'); END;
-- Weights: the league's count, numeric, nonnegative, a positive newest weight
-- and a sum of one within 1e-10. Scoring: exactly the league's statistics.
CREATE TRIGGER competition_settings_sport BEFORE INSERT ON competition_settings
WHEN json_array_length(NEW.performance_weights_json) IS NOT (
    SELECT json_array_length(l.weights_json) FROM competitions c JOIN leagues l ON l.league = c.league WHERE c.id = NEW.competition_id)
  OR EXISTS (SELECT 1 FROM json_each(NEW.performance_weights_json) WHERE type NOT IN ('integer', 'real') OR value < 0)
  OR json_extract(NEW.performance_weights_json, '$[0]') <= 0
  OR abs((SELECT SUM(value) FROM json_each(NEW.performance_weights_json)) - 1) > 0.0000000001
  OR EXISTS (SELECT 1 FROM json_each(NEW.fantasy_scoring_json) WHERE type NOT IN ('integer', 'real'))
  OR (SELECT group_concat(key, ',') FROM (SELECT key FROM json_each(NEW.fantasy_scoring_json) ORDER BY key)) IS NOT (
    SELECT group_concat(key, ',') FROM (
      SELECT j.key FROM competitions c JOIN leagues l ON l.league = c.league, json_each(l.scoring_json) j
      WHERE c.id = NEW.competition_id ORDER BY j.key))
BEGIN SELECT RAISE(ABORT, 'settings must use the league''s rating window and statistics'); END;

-- player_additions
CREATE TABLE player_additions_copy AS SELECT rowid AS copy_rowid, * FROM player_additions;
DROP TABLE player_additions;

-- D21: players added after initialization. An addition joins the pool
-- immediately but has no price until the next published weekly settlement
-- prices it at its position's median. The entry columns are set once, by that
-- publication.
CREATE TABLE player_additions (
  competition_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  position TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  requested_by TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  entry_period_id TEXT,
  entry_season INTEGER,
  entry_week INTEGER CHECK (entry_week >= 1),
  PRIMARY KEY (competition_id, player_id),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id),
  FOREIGN KEY (competition_id, entry_period_id) REFERENCES market_periods(competition_id, id),
  CHECK ((entry_period_id IS NULL) = (entry_season IS NULL) AND (entry_season IS NULL) = (entry_week IS NULL))
) STRICT;
INSERT INTO player_additions (rowid, competition_id, player_id, position, requested_at, requested_by, reason,
  entry_period_id, entry_season, entry_week)
SELECT copy_rowid, competition_id, player_id, position, requested_at, requested_by, reason,
  entry_period_id, entry_season, entry_week
FROM player_additions_copy ORDER BY copy_rowid;
DROP TABLE player_additions_copy;

CREATE TRIGGER player_additions_no_replace BEFORE INSERT ON player_additions
WHEN EXISTS (SELECT 1 FROM player_additions WHERE competition_id = NEW.competition_id AND player_id = NEW.player_id)
BEGIN SELECT RAISE(ABORT, 'player addition already exists'); END;
CREATE TRIGGER player_additions_league_position BEFORE INSERT ON player_additions
WHEN NOT EXISTS (
  SELECT 1 FROM competitions c JOIN league_positions lp ON lp.league = c.league AND lp.position = NEW.position
  WHERE c.id = NEW.competition_id
)
BEGIN SELECT RAISE(ABORT, 'position is not used by the competition''s league'); END;
CREATE TRIGGER player_additions_entry_once BEFORE UPDATE ON player_additions
WHEN OLD.entry_period_id IS NOT NULL
  OR NEW.competition_id IS NOT OLD.competition_id OR NEW.player_id IS NOT OLD.player_id
  OR NEW.position IS NOT OLD.position OR NEW.requested_at IS NOT OLD.requested_at
  OR NEW.requested_by IS NOT OLD.requested_by OR NEW.reason IS NOT OLD.reason
BEGIN SELECT RAISE(ABORT, 'player addition is immutable once requested or entered'); END;
CREATE TRIGGER player_additions_entry_week BEFORE UPDATE OF entry_week ON player_additions
WHEN NEW.entry_week > (SELECT final_week FROM competitions WHERE id = NEW.competition_id)
BEGIN SELECT RAISE(ABORT, 'entry week is after the competition''s final week'); END;
CREATE TRIGGER player_additions_no_delete BEFORE DELETE ON player_additions
BEGIN SELECT RAISE(ABORT, 'player additions are retained for audit'); END;

-- competition_player_positions
CREATE TABLE competition_player_positions_copy AS SELECT rowid AS copy_rowid, * FROM competition_player_positions;
DROP TABLE competition_player_positions;

-- A position change takes effect from the first settled game where the frozen
-- import lists the player at the new position. Earlier history is unchanged.
CREATE TABLE competition_player_positions (
  competition_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  position TEXT NOT NULL,
  season INTEGER NOT NULL,
  week INTEGER NOT NULL CHECK (week >= 1),
  import_id TEXT NOT NULL REFERENCES data_imports(id),
  price_version_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (competition_id, player_id, season, week),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id),
  FOREIGN KEY (competition_id, price_version_id) REFERENCES price_versions(competition_id, id)
) STRICT;
INSERT INTO competition_player_positions (rowid, competition_id, player_id, position, season, week, import_id,
  price_version_id, created_at)
SELECT copy_rowid, competition_id, player_id, position, season, week, import_id, price_version_id, created_at
FROM competition_player_positions_copy ORDER BY copy_rowid;
DROP TABLE competition_player_positions_copy;

CREATE TRIGGER competition_player_positions_no_replace BEFORE INSERT ON competition_player_positions
WHEN EXISTS (SELECT 1 FROM competition_player_positions WHERE competition_id = NEW.competition_id AND player_id = NEW.player_id AND season = NEW.season AND week = NEW.week)
BEGIN SELECT RAISE(ABORT, 'position change already recorded'); END;
CREATE TRIGGER competition_player_positions_league BEFORE INSERT ON competition_player_positions
WHEN NOT EXISTS (
  SELECT 1 FROM competitions c JOIN league_positions lp ON lp.league = c.league AND lp.position = NEW.position
  WHERE c.id = NEW.competition_id AND NEW.week <= c.final_week
)
BEGIN SELECT RAISE(ABORT, 'position or week is not used by the competition''s league'); END;
CREATE TRIGGER competition_player_positions_no_update BEFORE UPDATE ON competition_player_positions
BEGIN SELECT RAISE(ABORT, 'position history is immutable'); END;
CREATE TRIGGER competition_player_positions_no_delete BEFORE DELETE ON competition_player_positions
BEGIN SELECT RAISE(ABORT, 'position history is immutable'); END;
