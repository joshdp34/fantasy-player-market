-- D34: no maximum share price. The user removed the $200 cap for the NFL and
-- men's college basketball on December 9, 2026. The $5 minimum and the 15%
-- weekly limit stay.
--
-- competition_settings is rebuilt so maximum_price_cents can be NULL, meaning no
-- maximum, and new settings default to it. Existing rows keep their values, so
-- published periods and their replays keep the $200 cap they used. The table's
-- triggers are recreated unchanged.
--
-- Draft and active competitions then get a new settings version without the
-- cap. Open and settled periods keep the version they froze; the next period
-- opens with this one.
PRAGMA defer_foreign_keys = on;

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
  -- NULL means no maximum (D34).
  maximum_price_cents INTEGER CHECK (maximum_price_cents IS NULL OR maximum_price_cents >= minimum_price_cents),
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
SELECT copy_rowid, competition_id, version, starting_cash_cents, performance_weights_json,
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

INSERT INTO competition_settings(competition_id, version, starting_cash_cents, performance_weights_json,
  base_price_cents, performance_multiplier, smoothing_alpha, demand_lambda, liquidity_parameter, maximum_weekly_change,
  minimum_price_cents, maximum_price_cents, maximum_shares_per_player, maximum_concentration, transaction_fee_rate,
  fantasy_scoring_json, formula_version, starting_cash_percentile_bp, starting_cash_minimum_population)
SELECT s.competition_id, s.version + 1, s.starting_cash_cents, s.performance_weights_json,
  s.base_price_cents, s.performance_multiplier, s.smoothing_alpha, s.demand_lambda, s.liquidity_parameter, s.maximum_weekly_change,
  s.minimum_price_cents, NULL, s.maximum_shares_per_player, s.maximum_concentration, s.transaction_fee_rate,
  s.fantasy_scoring_json, s.formula_version, s.starting_cash_percentile_bp, s.starting_cash_minimum_population
FROM competitions c JOIN competition_settings s ON s.competition_id = c.id AND s.version = c.active_settings_version
WHERE c.status IN ('DRAFT', 'ACTIVE') AND s.maximum_price_cents IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM competition_settings later WHERE later.competition_id = c.id AND later.version > s.version);

UPDATE competitions SET active_settings_version = active_settings_version + 1
WHERE status IN ('DRAFT', 'ACTIVE') AND EXISTS (
  SELECT 1 FROM competition_settings s WHERE s.competition_id = competitions.id
    AND s.version = competitions.active_settings_version + 1 AND s.maximum_price_cents IS NULL
);

INSERT INTO audit_logs(id, competition_id, actor_user_id, action, reason, details_json)
SELECT 'settings:' || c.id || ':' || c.active_settings_version, c.id, NULL, 'SETTINGS_CHANGED',
  'D34 removes the maximum share price from the next period',
  json_object('previousVersion', c.active_settings_version - 1, 'version', c.active_settings_version, 'maximumPriceCents', NULL)
FROM competitions c JOIN competition_settings s ON s.competition_id = c.id AND s.version = c.active_settings_version
WHERE c.status IN ('DRAFT', 'ACTIVE') AND s.maximum_price_cents IS NULL
  AND EXISTS (SELECT 1 FROM competition_settings prior WHERE prior.competition_id = c.id AND prior.version = c.active_settings_version - 1 AND prior.maximum_price_cents IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.id = 'settings:' || c.id || ':' || c.active_settings_version);
