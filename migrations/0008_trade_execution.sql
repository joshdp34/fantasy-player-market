-- A failed comparison must abort the batch, rather than silently affect zero rows.
-- Successful transactions delete their guard before committing.
CREATE TABLE trade_execution_guards (
  id TEXT PRIMARY KEY NOT NULL,
  passed INTEGER NOT NULL CONSTRAINT trade_snapshot_current CHECK(passed=1),
  executed_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
) STRICT;

-- is_tradeable remains the administrative stop for both directions.
ALTER TABLE competition_players ADD COLUMN buy_enabled INTEGER NOT NULL DEFAULT 1 CHECK(buy_enabled IN (0,1));
ALTER TABLE competition_players ADD COLUMN sell_enabled INTEGER NOT NULL DEFAULT 1 CHECK(sell_enabled IN (0,1));
