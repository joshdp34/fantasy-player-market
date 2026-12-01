CREATE TABLE players (
  id TEXT PRIMARY KEY NOT NULL,
  external_player_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'nflverse',
  sport TEXT NOT NULL DEFAULT 'football',
  league TEXT NOT NULL DEFAULT 'NFL',
  display_name TEXT NOT NULL,
  position TEXT NOT NULL,
  team TEXT,
  status TEXT NOT NULL DEFAULT 'UNKNOWN',
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  UNIQUE (provider, league, external_player_id)
) STRICT;

CREATE TABLE competition_players (
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  is_tradeable INTEGER NOT NULL DEFAULT 1 CHECK (is_tradeable IN (0, 1)),
  initial_price_cents INTEGER CHECK (initial_price_cents BETWEEN 1 AND 9007199254740991),
  added_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (competition_id, player_id)
) STRICT;

CREATE TABLE games (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL DEFAULT 'nflverse',
  external_game_id TEXT NOT NULL,
  league TEXT NOT NULL DEFAULT 'NFL',
  season INTEGER NOT NULL,
  season_type TEXT NOT NULL CHECK (season_type IN ('PRE', 'REG', 'POST')),
  week INTEGER NOT NULL CHECK (week > 0),
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  kickoff_at INTEGER,
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'IN_PROGRESS', 'FINAL', 'POSTPONED', 'CANCELLED', 'UNKNOWN')),
  source_updated_at INTEGER,
  UNIQUE (provider, league, external_game_id)
) STRICT;
CREATE INDEX games_season_week ON games(league, season, season_type, week, kickoff_at);

CREATE TABLE data_imports (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  source_url TEXT,
  source_checksum TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
  status TEXT NOT NULL DEFAULT 'STAGING' CHECK (status IN ('STAGING', 'COMPLETE', 'FAILED')),
  row_count INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  retrieved_at INTEGER NOT NULL,
  completed_at INTEGER,
  error_message TEXT,
  UNIQUE (provider, source_checksum, schema_version),
  CHECK (status <> 'COMPLETE' OR completed_at IS NOT NULL)
) STRICT;

-- Corrections create new revisions, even when they concern the same player/game.
CREATE TABLE player_game_stats (
  id TEXT PRIMARY KEY NOT NULL,
  import_id TEXT NOT NULL REFERENCES data_imports(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  game_id TEXT NOT NULL REFERENCES games(id),
  participation_status TEXT NOT NULL CHECK (participation_status IN ('PLAYED', 'INACTIVE', 'DID_NOT_PLAY', 'UNKNOWN')),
  participation_evidence_json TEXT CHECK (participation_evidence_json IS NULL OR json_valid(participation_evidence_json)),
  passing_yards REAL,
  passing_touchdowns INTEGER CHECK (passing_touchdowns >= 0),
  interceptions INTEGER CHECK (interceptions >= 0),
  rushing_yards REAL,
  rushing_touchdowns INTEGER CHECK (rushing_touchdowns >= 0),
  receptions INTEGER CHECK (receptions >= 0),
  receiving_yards REAL,
  receiving_touchdowns INTEGER CHECK (receiving_touchdowns >= 0),
  fumbles_lost INTEGER CHECK (fumbles_lost >= 0),
  two_point_conversions INTEGER CHECK (two_point_conversions >= 0),
  source_updated_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  UNIQUE (import_id, player_id, game_id),
  UNIQUE (id, player_id),
  CHECK (participation_status NOT IN ('PLAYED', 'INACTIVE', 'DID_NOT_PLAY') OR participation_evidence_json IS NOT NULL)
) STRICT;
CREATE INDEX player_game_stats_history ON player_game_stats(player_id, game_id, created_at);

CREATE TABLE market_periods (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  period_number INTEGER NOT NULL CHECK (period_number > 0),
  season INTEGER NOT NULL,
  week INTEGER NOT NULL CHECK (week > 0),
  settings_version INTEGER NOT NULL,
  opens_at INTEGER NOT NULL,
  closes_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'OPEN', 'LOCKED', 'SETTLING', 'COMPLETED', 'PAUSED')),
  opening_price_version_id TEXT,
  opening_snapshot_sealed_at INTEGER,
  settled_at INTEGER,
  UNIQUE (competition_id, id),
  UNIQUE (competition_id, period_number),
  UNIQUE (competition_id, season, week),
  UNIQUE (competition_id, id, opening_price_version_id),
  UNIQUE (competition_id, id, settings_version),
  CHECK (closes_at > opens_at),
  FOREIGN KEY (competition_id, settings_version) REFERENCES competition_settings(competition_id, version),
  FOREIGN KEY (competition_id, opening_price_version_id) REFERENCES price_versions(competition_id, id)
) STRICT;
CREATE UNIQUE INDEX one_open_period ON market_periods(competition_id) WHERE status = 'OPEN';
CREATE INDEX market_period_deadlines ON market_periods(status, closes_at);

CREATE TABLE period_opening_ownership (
  competition_id TEXT NOT NULL,
  market_period_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 0 AND 9007199254740991),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (competition_id, market_period_id, player_id),
  FOREIGN KEY (competition_id, market_period_id) REFERENCES market_periods(competition_id, id),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id)
) STRICT;

CREATE TABLE settlement_runs (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT NOT NULL,
  market_period_id TEXT NOT NULL,
  settings_version INTEGER NOT NULL,
  input_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PREPARING' CHECK (status IN ('PREPARING', 'READY', 'PUBLISHED', 'FAILED', 'ABANDONED')),
  checkpoint_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(checkpoint_json)),
  lease_owner TEXT,
  lease_expires_at INTEGER,
  error_message TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  published_at INTEGER,
  UNIQUE (competition_id, market_period_id, input_fingerprint),
  UNIQUE (competition_id, market_period_id, id),
  UNIQUE (competition_id, market_period_id, id, settings_version),
  FOREIGN KEY (competition_id, market_period_id, settings_version) REFERENCES market_periods(competition_id, id, settings_version),
  FOREIGN KEY (competition_id, settings_version) REFERENCES competition_settings(competition_id, version),
  CHECK (status <> 'PUBLISHED' OR published_at IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX one_published_settlement ON settlement_runs(competition_id, market_period_id) WHERE status = 'PUBLISHED';

CREATE TABLE price_versions (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  kind TEXT NOT NULL CHECK (kind IN ('INITIAL', 'SETTLEMENT')),
  market_period_id TEXT,
  settlement_run_id TEXT,
  settings_version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'STAGED' CHECK (status IN ('STAGED', 'PUBLISHED', 'ABANDONED')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  published_at INTEGER,
  UNIQUE (competition_id, id),
  UNIQUE (competition_id, id, market_period_id),
  UNIQUE (settlement_run_id),
  FOREIGN KEY (competition_id, market_period_id, settlement_run_id, settings_version) REFERENCES settlement_runs(competition_id, market_period_id, id, settings_version),
  FOREIGN KEY (competition_id, settings_version) REFERENCES competition_settings(competition_id, version),
  CHECK ((kind = 'INITIAL' AND market_period_id IS NULL AND settlement_run_id IS NULL) OR (kind = 'SETTLEMENT' AND market_period_id IS NOT NULL AND settlement_run_id IS NOT NULL)),
  CHECK (status <> 'PUBLISHED' OR published_at IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX one_published_price_period ON price_versions(competition_id, market_period_id) WHERE status = 'PUBLISHED' AND kind = 'SETTLEMENT';
CREATE UNIQUE INDEX one_initial_price_version ON price_versions(competition_id) WHERE status = 'PUBLISHED' AND kind = 'INITIAL';

CREATE TABLE market_prices (
  competition_id TEXT NOT NULL,
  price_version_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  previous_price_cents INTEGER CHECK (previous_price_cents BETWEEN 1 AND 9007199254740991),
  performance_rating REAL NOT NULL,
  performance_target_dollars REAL NOT NULL,
  fundamental_price_dollars REAL,
  starting_shares_outstanding INTEGER NOT NULL CHECK (starting_shares_outstanding >= 0),
  shares_bought INTEGER NOT NULL DEFAULT 0 CHECK (shares_bought >= 0),
  shares_sold INTEGER NOT NULL DEFAULT 0 CHECK (shares_sold >= 0),
  net_demand REAL NOT NULL DEFAULT 0 CHECK (net_demand BETWEEN -1 AND 1),
  demand_adjustment REAL NOT NULL DEFAULT 0,
  unrestricted_price_dollars REAL NOT NULL,
  lower_limit_cents INTEGER NOT NULL CHECK (lower_limit_cents > 0),
  upper_limit_cents INTEGER NOT NULL CHECK (upper_limit_cents >= lower_limit_cents),
  final_price_cents INTEGER NOT NULL CHECK (final_price_cents BETWEEN lower_limit_cents AND upper_limit_cents AND final_price_cents <= 9007199254740991),
  percentage_change REAL,
  explanation_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(explanation_json)),
  PRIMARY KEY (competition_id, price_version_id, player_id),
  UNIQUE (competition_id, price_version_id, player_id, final_price_cents),
  FOREIGN KEY (competition_id, price_version_id) REFERENCES price_versions(competition_id, id),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id)
) STRICT;
CREATE INDEX market_prices_player_history ON market_prices(competition_id, player_id, price_version_id);

CREATE TABLE settlement_observations (
  competition_id TEXT NOT NULL,
  price_version_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  observation_order INTEGER NOT NULL CHECK (observation_order BETWEEN 1 AND 3),
  stats_revision_id TEXT NOT NULL,
  fantasy_points REAL NOT NULL,
  effective_weight REAL NOT NULL CHECK (effective_weight >= 0 AND effective_weight <= 1),
  PRIMARY KEY (competition_id, price_version_id, player_id, observation_order),
  UNIQUE (competition_id, price_version_id, player_id, stats_revision_id),
  FOREIGN KEY (competition_id, price_version_id, player_id) REFERENCES market_prices(competition_id, price_version_id, player_id),
  FOREIGN KEY (stats_revision_id, player_id) REFERENCES player_game_stats(id, player_id)
) STRICT;
