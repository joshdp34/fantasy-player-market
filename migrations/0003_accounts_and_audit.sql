CREATE TABLE holdings (
  competition_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 0 AND 9007199254740991),
  total_cost_basis_cents INTEGER NOT NULL CHECK (total_cost_basis_cents BETWEEN 0 AND 9007199254740991),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (competition_id, user_id, player_id),
  CHECK (quantity > 0 OR total_cost_basis_cents = 0),
  FOREIGN KEY (competition_id, user_id) REFERENCES competition_members(competition_id, user_id),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id)
) STRICT;
CREATE INDEX holdings_player_ownership ON holdings(competition_id, player_id, quantity);

-- Request fingerprints and original responses are committed with the trade in step 7.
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
  FOREIGN KEY (competition_id, price_version_id, player_id, price_per_share_cents) REFERENCES market_prices(competition_id, price_version_id, player_id, final_price_cents),
  CHECK (total_amount_cents = quantity * price_per_share_cents),
  CHECK ((trade_type = 'BUY' AND cost_basis_delta_cents = total_amount_cents) OR (trade_type = 'SELL' AND cost_basis_delta_cents <= 0))
) STRICT;
CREATE INDEX trades_member_history ON trades(competition_id, user_id, created_at, id);
CREATE INDEX trades_period_demand ON trades(competition_id, market_period_id, player_id, trade_type);

CREATE TABLE cash_ledger (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('INITIAL_CREDIT', 'TRADE')),
  trade_id TEXT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN -9007199254740991 AND 9007199254740991 AND amount_cents <> 0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  UNIQUE (trade_id),
  CHECK ((entry_type = 'INITIAL_CREDIT' AND trade_id IS NULL AND amount_cents > 0) OR (entry_type = 'TRADE' AND trade_id IS NOT NULL)),
  FOREIGN KEY (competition_id, user_id) REFERENCES competition_members(competition_id, user_id),
  FOREIGN KEY (competition_id, user_id, trade_id) REFERENCES trades(competition_id, user_id, id)
) STRICT;
CREATE UNIQUE INDEX one_starting_credit ON cash_ledger(competition_id, user_id) WHERE entry_type = 'INITIAL_CREDIT';
CREATE INDEX cash_ledger_member ON cash_ledger(competition_id, user_id, created_at);

CREATE TABLE portfolio_snapshots (
  competition_id TEXT NOT NULL,
  price_version_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  cash_balance_cents INTEGER NOT NULL CHECK (cash_balance_cents BETWEEN 0 AND 9007199254740991),
  holdings_value_cents INTEGER NOT NULL CHECK (holdings_value_cents BETWEEN 0 AND 9007199254740991),
  total_portfolio_value_cents INTEGER NOT NULL CHECK (total_portfolio_value_cents BETWEEN 0 AND 9007199254740991),
  portfolio_return REAL NOT NULL,
  leaderboard_rank INTEGER CHECK (leaderboard_rank > 0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (competition_id, price_version_id, user_id),
  CHECK (total_portfolio_value_cents = cash_balance_cents + holdings_value_cents),
  FOREIGN KEY (competition_id, user_id) REFERENCES competition_members(competition_id, user_id),
  FOREIGN KEY (competition_id, price_version_id) REFERENCES price_versions(competition_id, id)
) STRICT;
CREATE INDEX portfolio_snapshot_history ON portfolio_snapshots(competition_id, user_id, price_version_id);
CREATE INDEX portfolio_snapshot_ranking ON portfolio_snapshots(competition_id, price_version_id, total_portfolio_value_cents DESC);

CREATE TABLE job_checkpoints (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT REFERENCES competitions(id),
  job_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETE', 'FAILED')),
  checkpoint_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(checkpoint_json)),
  lease_owner TEXT,
  lease_expires_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
) STRICT;

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT REFERENCES competitions(id),
  actor_user_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  reason TEXT,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
) STRICT;
CREATE INDEX audit_competition_history ON audit_logs(competition_id, created_at, id);

-- Internal diagnostics; never expose these unscoped views through the API.
CREATE VIEW cash_reconciliation AS
SELECT m.competition_id, m.user_id, m.cash_balance_cents,
  COALESCE(SUM(l.amount_cents), 0) AS ledger_balance_cents,
  m.cash_balance_cents - COALESCE(SUM(l.amount_cents), 0) AS difference_cents
FROM competition_members m LEFT JOIN cash_ledger l
ON l.competition_id = m.competition_id AND l.user_id = m.user_id
GROUP BY m.competition_id, m.user_id;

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
