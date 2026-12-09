-- D32: before kickoff, each trade moves its player's price (formula fpm-v2).
-- A trade's shares can execute at different cents, so the trades table no
-- longer requires the published price. It stores the exact total and the
-- per-share average rounded half up. fpm-v1 trades still must use the
-- published price; a trigger below keeps that rule.
--
-- SQLite cannot drop a table constraint in place, so trades is rebuilt. Its
-- rows are copied aside, the table is dropped and created again under the same
-- name, and the rows are inserted back. cash_ledger points at trades: the
-- deferred check counts those rows as broken when trades is dropped, and each
-- trade inserted back under the name trades clears its count. (Renaming a new
-- table to trades would not clear it, and the commit would fail.)
PRAGMA defer_foreign_keys = on;

-- Views and triggers that name trades, directly or through starting_cash_quotes,
-- are dropped first and recreated unchanged afterward.
DROP TRIGGER membership_initial_state;
DROP TRIGGER membership_funding_record;
DROP VIEW holdings_reconciliation;
DROP VIEW starting_cash_quotes;
DROP TRIGGER ledger_validate_entry;

CREATE TABLE trades_copy AS SELECT rowid AS copy_rowid, * FROM trades;
DROP TABLE trades;

CREATE TABLE trades (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT NOT NULL,
  market_period_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  price_version_id TEXT NOT NULL,
  trade_type TEXT NOT NULL CHECK (trade_type IN ('BUY', 'SELL')),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
  price_per_share_cents INTEGER NOT NULL CHECK (price_per_share_cents BETWEEN 1 AND 9007199254740991),
  transaction_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (transaction_fee_cents = 0),
  total_amount_cents INTEGER NOT NULL CHECK (total_amount_cents BETWEEN 1 AND 9007199254740991),
  cost_basis_delta_cents INTEGER NOT NULL CHECK (cost_basis_delta_cents BETWEEN -9007199254740991 AND 9007199254740991),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  request_fingerprint TEXT NOT NULL CHECK (length(request_fingerprint) = 64),
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  UNIQUE (competition_id, user_id, idempotency_key),
  UNIQUE (competition_id, user_id, id),
  FOREIGN KEY (competition_id, user_id) REFERENCES competition_members(competition_id, user_id),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id),
  FOREIGN KEY (competition_id, market_period_id, price_version_id) REFERENCES market_periods(competition_id, id, opening_price_version_id),
  -- The average per share, rounded half up. Fixed-price trades satisfy it exactly.
  CHECK (price_per_share_cents = (2 * total_amount_cents + quantity) / (2 * quantity)),
  CHECK ((trade_type = 'BUY' AND cost_basis_delta_cents = total_amount_cents) OR (trade_type = 'SELL' AND cost_basis_delta_cents <= 0))
) STRICT;

INSERT INTO trades(rowid, id, competition_id, market_period_id, user_id, player_id, price_version_id, trade_type, quantity,
  price_per_share_cents, transaction_fee_cents, total_amount_cents, cost_basis_delta_cents, idempotency_key,
  request_fingerprint, response_json, created_at)
SELECT copy_rowid, id, competition_id, market_period_id, user_id, player_id, price_version_id, trade_type, quantity,
  price_per_share_cents, transaction_fee_cents, total_amount_cents, cost_basis_delta_cents, idempotency_key,
  request_fingerprint, response_json, created_at
FROM trades_copy ORDER BY copy_rowid;
DROP TABLE trades_copy;

CREATE INDEX trades_member_history ON trades(competition_id, user_id, created_at, id);
CREATE INDEX trades_period_demand ON trades(competition_id, market_period_id, player_id, trade_type);

CREATE TRIGGER trades_no_replace BEFORE INSERT ON trades
WHEN EXISTS (SELECT 1 FROM trades WHERE id = NEW.id OR (competition_id = NEW.competition_id AND user_id = NEW.user_id AND idempotency_key = NEW.idempotency_key))
BEGIN SELECT RAISE(ABORT, 'trades is append-only'); END;
CREATE TRIGGER trades_no_update BEFORE UPDATE ON trades
BEGIN SELECT RAISE(ABORT, 'trades is append-only'); END;
CREATE TRIGGER trades_no_delete BEFORE DELETE ON trades
BEGIN SELECT RAISE(ABORT, 'trades is append-only'); END;
CREATE TRIGGER trade_requires_published_price BEFORE INSERT ON trades
WHEN NOT EXISTS (SELECT 1 FROM price_versions WHERE competition_id = NEW.competition_id AND id = NEW.price_version_id AND status = 'PUBLISHED')
BEGIN SELECT RAISE(ABORT, 'trade requires published prices'); END;
-- Replaces the old foreign key to market_prices: the player needs a published
-- opening price, and a fixed-price (fpm-v1) week trades at exactly that price.
CREATE TRIGGER trade_requires_player_price BEFORE INSERT ON trades
WHEN NOT EXISTS (
  SELECT 1 FROM market_prices mp
  JOIN market_periods p ON p.competition_id = mp.competition_id AND p.id = NEW.market_period_id
  JOIN competition_settings s ON s.competition_id = p.competition_id AND s.version = p.settings_version
  WHERE mp.competition_id = NEW.competition_id AND mp.price_version_id = NEW.price_version_id AND mp.player_id = NEW.player_id
    AND (s.formula_version <> 'fpm-v1' OR NEW.total_amount_cents = NEW.quantity * mp.final_price_cents)
)
BEGIN SELECT RAISE(ABORT, 'trade price does not match the published price'); END;

CREATE TRIGGER ledger_validate_entry BEFORE INSERT ON cash_ledger
BEGIN
  SELECT RAISE(ABORT, 'starting credit does not match membership')
    WHERE NEW.entry_type = 'INITIAL_CREDIT' AND NOT EXISTS (
      SELECT 1 FROM competition_members WHERE competition_id = NEW.competition_id AND user_id = NEW.user_id AND starting_cash_cents = NEW.amount_cents
    );
  SELECT RAISE(ABORT, 'ledger entry does not match trade')
    WHERE NEW.entry_type = 'TRADE' AND NOT EXISTS (
      SELECT 1 FROM trades WHERE id = NEW.trade_id AND competition_id = NEW.competition_id AND user_id = NEW.user_id
      AND NEW.amount_cents = CASE trade_type WHEN 'BUY' THEN -total_amount_cents ELSE total_amount_cents END
    );
END;

CREATE VIEW holdings_reconciliation AS
WITH account_players AS (
  SELECT competition_id, user_id, player_id FROM holdings
  UNION SELECT competition_id, user_id, player_id FROM trades
), activity AS (
  SELECT competition_id, user_id, player_id,
    SUM(CASE trade_type WHEN 'BUY' THEN quantity ELSE -quantity END) AS trade_quantity,
    SUM(cost_basis_delta_cents) AS trade_cost_basis_cents
  FROM trades GROUP BY competition_id, user_id, player_id
)
SELECT p.competition_id, p.user_id, p.player_id,
  COALESCE(h.quantity, 0) AS quantity,
  COALESCE(a.trade_quantity, 0) AS trade_quantity,
  COALESCE(h.quantity, 0) - COALESCE(a.trade_quantity, 0) AS quantity_difference,
  COALESCE(h.total_cost_basis_cents, 0) - COALESCE(a.trade_cost_basis_cents, 0) AS cost_basis_difference_cents
FROM account_players p LEFT JOIN holdings h USING (competition_id, user_id, player_id)
LEFT JOIN activity a USING (competition_id, user_id, player_id);

CREATE VIEW starting_cash_quotes AS
WITH valued AS (
  SELECT m.competition_id, m.user_id,
    m.cash_balance_cents + COALESCE(SUM(h.quantity * p.final_price_cents), 0) AS total_cents,
    COUNT(h.player_id) - COUNT(p.player_id) AS unpriced
  FROM competition_members m
  JOIN competitions c ON c.id = m.competition_id
  LEFT JOIN holdings h ON h.competition_id = m.competition_id AND h.user_id = m.user_id AND h.quantity > 0
  LEFT JOIN market_prices p ON p.competition_id = c.id AND p.price_version_id = c.active_price_version_id AND p.player_id = h.player_id
  WHERE m.status IN ('ACTIVE', 'SUSPENDED')
    AND EXISTS (SELECT 1 FROM trades t WHERE t.competition_id = m.competition_id AND t.user_id = m.user_id)
  GROUP BY m.competition_id, m.user_id
), ranked AS (
  SELECT competition_id, total_cents, unpriced,
    ROW_NUMBER() OVER (PARTITION BY competition_id ORDER BY total_cents, user_id) AS position
  FROM valued
), summary AS (
  SELECT c.id AS competition_id, s.version AS settings_version, c.active_price_version_id AS price_version_id,
    s.starting_cash_cents AS fallback_cents, s.starting_cash_percentile_bp AS percentile_bp,
    s.starting_cash_minimum_population AS minimum_population,
    (SELECT COUNT(*) FROM ranked r WHERE r.competition_id = c.id) AS population,
    (SELECT COALESCE(SUM(r.unpriced), 0) FROM ranked r WHERE r.competition_id = c.id) AS unpriced
  FROM competitions c
  JOIN competition_settings s ON s.competition_id = c.id AND s.version = c.active_settings_version
)
SELECT q.competition_id, q.settings_version, q.price_version_id, q.percentile_bp, q.minimum_population, q.population,
  CASE WHEN q.population >= q.minimum_population THEN 'PERCENTILE' ELSE 'FALLBACK' END AS method,
  CASE
    WHEN q.population < q.minimum_population THEN q.fallback_cents
    WHEN q.unpriced = 0 THEN (
      SELECT r.total_cents FROM ranked r
      WHERE r.competition_id = q.competition_id AND r.position = (q.percentile_bp * q.population + 9999) / 10000
    )
  END AS starting_cash_cents
FROM summary q;

CREATE TRIGGER membership_initial_state BEFORE INSERT ON competition_members
BEGIN
  SELECT RAISE(ABORT, 'membership already exists')
    WHERE EXISTS (SELECT 1 FROM competition_members WHERE id = NEW.id OR (competition_id = NEW.competition_id AND user_id = NEW.user_id));
  SELECT RAISE(ABORT, 'membership must start at zero before ledger credit')
    WHERE NEW.cash_balance_cents <> 0;
  SELECT RAISE(ABORT, 'starting cash must equal the current quote')
    WHERE NOT EXISTS (
      SELECT 1 FROM starting_cash_quotes q
      WHERE q.competition_id = NEW.competition_id AND q.settings_version = NEW.settings_version
        AND q.starting_cash_cents = NEW.starting_cash_cents
    );
END;

CREATE TRIGGER membership_funding_record AFTER INSERT ON competition_members
BEGIN
  INSERT INTO membership_funding_records (competition_id, user_id, settings_version, method, percentile_bp,
    minimum_population, population, price_version_id, starting_cash_cents, created_at)
  SELECT NEW.competition_id, NEW.user_id, q.settings_version, q.method, q.percentile_bp,
    q.minimum_population, q.population, q.price_version_id, NEW.starting_cash_cents, NEW.joined_at
  FROM starting_cash_quotes q
  WHERE q.competition_id = NEW.competition_id AND q.starting_cash_cents = NEW.starting_cash_cents;
  SELECT RAISE(ABORT, 'membership funding was not recorded')
    WHERE NOT EXISTS (SELECT 1 FROM membership_funding_records WHERE competition_id = NEW.competition_id AND user_id = NEW.user_id);
END;

-- Shares bought and sold per player in each period, kept by the trigger below
-- so a trade can read the live price in one row. Settlement still totals the
-- trades themselves. Like the trades it comes from, it is private until the
-- period settles.
CREATE TABLE period_player_demand (
  competition_id TEXT NOT NULL,
  market_period_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  shares_bought INTEGER NOT NULL DEFAULT 0 CHECK (shares_bought BETWEEN 0 AND 9007199254740991),
  shares_sold INTEGER NOT NULL DEFAULT 0 CHECK (shares_sold BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (competition_id, market_period_id, player_id),
  FOREIGN KEY (competition_id, market_period_id) REFERENCES market_periods(competition_id, id),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id)
) STRICT, WITHOUT ROWID;

INSERT INTO period_player_demand(competition_id, market_period_id, player_id, shares_bought, shares_sold)
SELECT competition_id, market_period_id, player_id,
  SUM(CASE trade_type WHEN 'BUY' THEN quantity ELSE 0 END),
  SUM(CASE trade_type WHEN 'SELL' THEN quantity ELSE 0 END)
FROM trades GROUP BY competition_id, market_period_id, player_id;

CREATE TRIGGER trades_record_demand AFTER INSERT ON trades
BEGIN
  INSERT INTO period_player_demand(competition_id, market_period_id, player_id, shares_bought, shares_sold)
  VALUES (NEW.competition_id, NEW.market_period_id, NEW.player_id,
    CASE NEW.trade_type WHEN 'BUY' THEN NEW.quantity ELSE 0 END,
    CASE NEW.trade_type WHEN 'SELL' THEN NEW.quantity ELSE 0 END)
  ON CONFLICT(competition_id, market_period_id, player_id) DO UPDATE SET
    shares_bought = shares_bought + excluded.shares_bought,
    shares_sold = shares_sold + excluded.shares_sold;
END;

-- Draft and active competitions switch to fpm-v2 through a new settings
-- version. Open and settled periods keep the version they froze; the next
-- period opens with this one.
INSERT INTO competition_settings(competition_id, version, starting_cash_cents, performance_weight_1, performance_weight_2,
  performance_weight_3, base_price_cents, performance_multiplier, smoothing_alpha, demand_lambda, liquidity_parameter,
  maximum_weekly_change, minimum_price_cents, maximum_price_cents, maximum_shares_per_player, maximum_concentration,
  transaction_fee_rate, fantasy_scoring_json, formula_version, starting_cash_percentile_bp, starting_cash_minimum_population)
SELECT s.competition_id, s.version + 1, s.starting_cash_cents, s.performance_weight_1, s.performance_weight_2,
  s.performance_weight_3, s.base_price_cents, s.performance_multiplier, s.smoothing_alpha, s.demand_lambda, s.liquidity_parameter,
  s.maximum_weekly_change, s.minimum_price_cents, s.maximum_price_cents, s.maximum_shares_per_player, s.maximum_concentration,
  s.transaction_fee_rate, s.fantasy_scoring_json, 'fpm-v2', s.starting_cash_percentile_bp, s.starting_cash_minimum_population
FROM competitions c JOIN competition_settings s ON s.competition_id = c.id AND s.version = c.active_settings_version
WHERE c.status IN ('DRAFT', 'ACTIVE') AND s.formula_version = 'fpm-v1'
  AND NOT EXISTS (SELECT 1 FROM competition_settings later WHERE later.competition_id = c.id AND later.version > s.version);

UPDATE competitions SET active_settings_version = active_settings_version + 1
WHERE status IN ('DRAFT', 'ACTIVE') AND EXISTS (
  SELECT 1 FROM competition_settings s WHERE s.competition_id = competitions.id
    AND s.version = competitions.active_settings_version + 1 AND s.formula_version = 'fpm-v2'
);

INSERT INTO audit_logs(id, competition_id, actor_user_id, action, reason, details_json)
SELECT 'settings:' || c.id || ':' || c.active_settings_version, c.id, NULL, 'SETTINGS_CHANGED',
  'D32 live prices start with the next period',
  json_object('previousVersion', c.active_settings_version - 1, 'version', c.active_settings_version, 'formulaVersion', 'fpm-v2')
FROM competitions c JOIN competition_settings s ON s.competition_id = c.id AND s.version = c.active_settings_version
WHERE c.status IN ('DRAFT', 'ACTIVE') AND s.formula_version = 'fpm-v2'
  AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.id = 'settings:' || c.id || ':' || c.active_settings_version);
