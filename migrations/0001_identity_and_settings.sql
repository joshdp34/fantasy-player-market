CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  display_name TEXT NOT NULL,
  oauth_provider TEXT NOT NULL,
  oauth_subject TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  UNIQUE (oauth_provider, oauth_subject)
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL CHECK (length(token_hash) = 64),
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  CHECK (expires_at > created_at)
) STRICT;
CREATE INDEX sessions_user_expiry ON sessions(user_id, expires_at);

-- Lifecycle is separate from the current market period's trading state.
CREATE TABLE competitions (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sport TEXT NOT NULL DEFAULT 'football',
  league TEXT NOT NULL DEFAULT 'NFL',
  season INTEGER NOT NULL CHECK (season >= 1999),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ACTIVE', 'COMPLETED', 'ARCHIVED')),
  join_code_hash TEXT UNIQUE,
  active_settings_version INTEGER,
  current_period_id TEXT,
  active_price_version_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (id, active_settings_version) REFERENCES competition_settings(competition_id, version),
  FOREIGN KEY (id, current_period_id) REFERENCES market_periods(competition_id, id),
  FOREIGN KEY (id, active_price_version_id) REFERENCES price_versions(competition_id, id)
) STRICT;

-- Every row is an immutable configuration snapshot. Editing creates a new version.
CREATE TABLE competition_settings (
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  version INTEGER NOT NULL CHECK (version > 0),
  starting_cash_cents INTEGER NOT NULL DEFAULT 1000000 CHECK (starting_cash_cents BETWEEN 1 AND 9007199254740991),
  performance_weight_1 REAL NOT NULL DEFAULT 0.50 CHECK (performance_weight_1 >= 0),
  performance_weight_2 REAL NOT NULL DEFAULT 0.30 CHECK (performance_weight_2 >= 0),
  performance_weight_3 REAL NOT NULL DEFAULT 0.20 CHECK (performance_weight_3 >= 0),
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
  fantasy_scoring_json TEXT NOT NULL DEFAULT '{"passing_yards":0.04,"passing_touchdowns":4,"interceptions":-2,"rushing_yards":0.1,"rushing_touchdowns":6,"receptions":0.5,"receiving_yards":0.1,"receiving_touchdowns":6,"fumbles_lost":-2,"two_point_conversions":2}' CHECK (json_valid(fantasy_scoring_json)),
  formula_version TEXT NOT NULL DEFAULT 'fpm-v1',
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (competition_id, version),
  CHECK (abs(performance_weight_1 + performance_weight_2 + performance_weight_3 - 1) <= 0.0000000001)
) STRICT;

CREATE TABLE competition_members (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  settings_version INTEGER NOT NULL,
  starting_cash_cents INTEGER NOT NULL CHECK (starting_cash_cents BETWEEN 1 AND 9007199254740991),
  cash_balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (cash_balance_cents BETWEEN 0 AND 9007199254740991),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'WITHDRAWN')),
  joined_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  UNIQUE (competition_id, user_id),
  FOREIGN KEY (competition_id, settings_version) REFERENCES competition_settings(competition_id, version)
) STRICT;
CREATE INDEX competition_members_user ON competition_members(user_id, competition_id);
