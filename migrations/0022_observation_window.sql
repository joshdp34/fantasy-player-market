-- D33 phase 6: a basketball rating uses five observations, newest first.
--
-- settlement_observations limited observation_order to 1 to 3, the NFL
-- window. The rating window is the number of weights in a competition's
-- settings, which the engine caps at 10 (MAX_WEIGHTS). The table is rebuilt
-- with that limit and its triggers from 0004 are recreated unchanged.
PRAGMA defer_foreign_keys = on;

CREATE TABLE settlement_observations_copy AS SELECT rowid AS copy_rowid, * FROM settlement_observations;
DROP TABLE settlement_observations;
CREATE TABLE settlement_observations (
  competition_id TEXT NOT NULL,
  price_version_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  observation_order INTEGER NOT NULL CHECK (observation_order BETWEEN 1 AND 10),
  stats_revision_id TEXT NOT NULL,
  fantasy_points REAL NOT NULL,
  effective_weight REAL NOT NULL CHECK (effective_weight >= 0 AND effective_weight <= 1),
  PRIMARY KEY (competition_id, price_version_id, player_id, observation_order),
  UNIQUE (competition_id, price_version_id, player_id, stats_revision_id),
  FOREIGN KEY (competition_id, price_version_id, player_id) REFERENCES market_prices(competition_id, price_version_id, player_id),
  FOREIGN KEY (stats_revision_id, player_id) REFERENCES player_game_stats(id, player_id)
) STRICT;
INSERT INTO settlement_observations (rowid, competition_id, price_version_id, player_id, observation_order, stats_revision_id, fantasy_points, effective_weight)
SELECT copy_rowid, competition_id, price_version_id, player_id, observation_order, stats_revision_id, fantasy_points, effective_weight
FROM settlement_observations_copy ORDER BY copy_rowid;
DROP TABLE settlement_observations_copy;

CREATE TRIGGER settlement_observations_no_replace BEFORE INSERT ON settlement_observations
WHEN EXISTS (SELECT 1 FROM settlement_observations WHERE competition_id = NEW.competition_id AND price_version_id = NEW.price_version_id AND player_id = NEW.player_id AND (observation_order = NEW.observation_order OR stats_revision_id = NEW.stats_revision_id))
BEGIN SELECT RAISE(ABORT, 'settlement_observations is append-only'); END;
CREATE TRIGGER settlement_observations_no_update BEFORE UPDATE ON settlement_observations
BEGIN SELECT RAISE(ABORT, 'settlement_observations is append-only'); END;
CREATE TRIGGER settlement_observations_no_delete BEFORE DELETE ON settlement_observations
BEGIN SELECT RAISE(ABORT, 'settlement_observations is append-only'); END;
CREATE TRIGGER settlement_observations_staging_only BEFORE INSERT ON settlement_observations
WHEN NOT EXISTS (SELECT 1 FROM price_versions WHERE competition_id = NEW.competition_id AND id = NEW.price_version_id AND status = 'STAGED')
BEGIN SELECT RAISE(ABORT, 'price version is not staged'); END;
CREATE TRIGGER observations_require_complete_import BEFORE INSERT ON settlement_observations
WHEN NOT EXISTS (
  SELECT 1 FROM player_game_stats s JOIN data_imports i ON i.id = s.import_id
  WHERE s.id = NEW.stats_revision_id AND s.player_id = NEW.player_id AND i.status = 'COMPLETE'
)
BEGIN SELECT RAISE(ABORT, 'settlement observation requires completed import'); END;
