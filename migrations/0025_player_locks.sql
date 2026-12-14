-- D35: each player locks at his team's first game of the week instead of the
-- whole market locking at the week's first game. The period closes at the
-- week's last game. period_player_locks holds each player's lock for a period;
-- market_periods.player_locks_at records when they were set. Until then a
-- player locks at the period's close, which is still the week's first game.

ALTER TABLE market_periods ADD COLUMN player_locks_at INTEGER;

CREATE TABLE period_player_locks (
  competition_id TEXT NOT NULL,
  market_period_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  locks_at INTEGER NOT NULL CHECK (locks_at >= 0),
  PRIMARY KEY (competition_id, market_period_id, player_id),
  FOREIGN KEY (competition_id, market_period_id) REFERENCES market_periods(competition_id, id),
  FOREIGN KEY (competition_id, player_id) REFERENCES competition_players(competition_id, player_id)
) STRICT, WITHOUT ROWID;

-- A lock can move earlier, never later, so a postponement or a team change
-- cannot reopen a player whose game has started.
CREATE TRIGGER player_lock_no_extension BEFORE UPDATE OF locks_at ON period_player_locks
WHEN NEW.locks_at > OLD.locks_at
BEGIN SELECT RAISE(ABORT, 'player lock cannot be extended'); END;
CREATE TRIGGER player_locks_set_once BEFORE UPDATE OF player_locks_at ON market_periods
WHEN OLD.player_locks_at IS NOT NULL AND NEW.player_locks_at IS NOT OLD.player_locks_at
BEGIN SELECT RAISE(ABORT, 'player locks are already set'); END;

-- Setting the locks may move the close from the week's first game to its last
-- and reopen a week that locked at its first game. Nothing else can.
DROP TRIGGER market_permitted_transition;
CREATE TRIGGER market_permitted_transition BEFORE UPDATE OF status ON market_periods
WHEN NEW.status<>OLD.status AND NOT (
  (OLD.status='DRAFT' AND NEW.status IN ('OPEN','LOCKED','PAUSED')) OR
  (OLD.status='OPEN' AND NEW.status IN ('LOCKED','PAUSED')) OR
  (OLD.status='LOCKED' AND NEW.status IN ('SETTLING','PAUSED')) OR
  (OLD.status='LOCKED' AND NEW.status='OPEN' AND OLD.player_locks_at IS NULL AND NEW.player_locks_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM settlement_runs WHERE market_period_id=OLD.id)) OR
  (OLD.status='SETTLING' AND NEW.status IN ('COMPLETED','PAUSED')) OR
  (OLD.status='PAUSED' AND NEW.status IN ('OPEN','LOCKED','SETTLING')))
BEGIN SELECT RAISE(ABORT,'invalid market transition'); END;
DROP TRIGGER enforced_deadline_no_extension;
CREATE TRIGGER enforced_deadline_no_extension BEFORE UPDATE OF closes_at ON market_periods
WHEN NEW.closes_at>OLD.closes_at AND (OLD.status IN ('LOCKED','SETTLING','COMPLETED') OR OLD.closes_at<=CAST(unixepoch('subsec')*1000 AS INTEGER))
  AND NOT (OLD.status IN ('DRAFT','OPEN','LOCKED','PAUSED') AND OLD.player_locks_at IS NULL AND NEW.player_locks_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM settlement_runs WHERE market_period_id=OLD.id))
BEGIN SELECT RAISE(ABORT,'enforced deadline cannot be extended'); END;
