-- D27: one competition per league and season. Competitions end after their
-- week-18 settlement instead of rolling into the next season. The creation
-- route allows one competition per league and season.
UPDATE competitions SET continuous = 0 WHERE status = 'DRAFT' AND continuous = 1;

-- D28: orders placed while a week is locked. They fill at the next week's
-- opening prices, through the normal trade checks, when that week opens.
CREATE TABLE pending_orders (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  placed_period_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'FILLED', 'REJECTED', 'CANCELLED')),
  filled_quantity INTEGER CHECK (filled_quantity IS NULL OR filled_quantity > 0),
  trade_id TEXT,
  message TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  UNIQUE (competition_id, user_id, idempotency_key),
  FOREIGN KEY (competition_id, user_id) REFERENCES competition_members(competition_id, user_id),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id),
  FOREIGN KEY (competition_id, placed_period_id) REFERENCES market_periods(competition_id, id),
  CHECK ((status = 'PENDING') = (resolved_at IS NULL)),
  CHECK ((status = 'FILLED') = (trade_id IS NOT NULL AND filled_quantity IS NOT NULL))
) STRICT;
CREATE INDEX pending_orders_queue ON pending_orders(competition_id, status, created_at, id);
CREATE INDEX pending_orders_member ON pending_orders(competition_id, user_id, created_at);
CREATE TRIGGER pending_orders_resolved_immutable BEFORE UPDATE ON pending_orders
WHEN OLD.status <> 'PENDING'
BEGIN SELECT RAISE(ABORT, 'resolved orders are immutable'); END;
CREATE TRIGGER pending_orders_no_delete BEFORE DELETE ON pending_orders
BEGIN SELECT RAISE(ABORT, 'orders are retained for audit'); END;
