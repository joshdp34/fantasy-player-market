CREATE TABLE settlement_leases (
  competition_id TEXT NOT NULL,
  market_period_id TEXT NOT NULL,
  owner_token TEXT NOT NULL CHECK(length(owner_token)=43),
  generation INTEGER NOT NULL CHECK(generation>0),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(competition_id,market_period_id),
  FOREIGN KEY(competition_id,market_period_id) REFERENCES market_periods(competition_id,id)
) STRICT;

-- Each settlement batch must assert lease ownership before mutating staged data.
CREATE TABLE settlement_write_guards (
  id TEXT PRIMARY KEY NOT NULL,
  passed INTEGER NOT NULL CONSTRAINT settlement_lease_current CHECK(passed=1)
) STRICT;
