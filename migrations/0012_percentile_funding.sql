-- D18: a new member's starting cash is a percentile of existing portfolio values.
-- starting_cash_cents remains the fallback used below the minimum population.
ALTER TABLE competition_settings ADD COLUMN starting_cash_percentile_bp INTEGER NOT NULL DEFAULT 2500
  CHECK (starting_cash_percentile_bp BETWEEN 1 AND 10000);
ALTER TABLE competition_settings ADD COLUMN starting_cash_minimum_population INTEGER NOT NULL DEFAULT 50
  CHECK (starting_cash_minimum_population >= 1);

-- One quote per competition from its active settings and active published prices.
-- The population is ACTIVE and SUSPENDED members with at least one trade. Values
-- are cash plus holdings at the active price version, in integer cents. The
-- nearest-rank position is ceil(basis points * population / 10000), so the quote
-- is one member's exact value and needs no rounding. A held player without an
-- active price leaves the percentile quote empty, which blocks admission.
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

-- Immutable record of the inputs behind each starting credit.
CREATE TABLE membership_funding_records (
  competition_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  settings_version INTEGER NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('PERCENTILE', 'FALLBACK')),
  percentile_bp INTEGER NOT NULL CHECK (percentile_bp BETWEEN 1 AND 10000),
  minimum_population INTEGER NOT NULL CHECK (minimum_population >= 1),
  population INTEGER NOT NULL CHECK (population >= 0),
  price_version_id TEXT,
  starting_cash_cents INTEGER NOT NULL CHECK (starting_cash_cents BETWEEN 1 AND 9007199254740991),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (competition_id, user_id),
  FOREIGN KEY (competition_id, user_id) REFERENCES competition_members(competition_id, user_id),
  FOREIGN KEY (competition_id, settings_version) REFERENCES competition_settings(competition_id, version),
  FOREIGN KEY (competition_id, price_version_id) REFERENCES price_versions(competition_id, id),
  CHECK ((method = 'PERCENTILE') = (population >= minimum_population))
) STRICT;
CREATE TRIGGER membership_funding_records_no_replace BEFORE INSERT ON membership_funding_records
WHEN EXISTS (SELECT 1 FROM membership_funding_records WHERE competition_id = NEW.competition_id AND user_id = NEW.user_id)
BEGIN SELECT RAISE(ABORT, 'membership funding is already recorded'); END;
CREATE TRIGGER membership_funding_records_no_update BEFORE UPDATE ON membership_funding_records
BEGIN SELECT RAISE(ABORT, 'membership funding records are immutable'); END;
CREATE TRIGGER membership_funding_records_no_delete BEFORE DELETE ON membership_funding_records
BEGIN SELECT RAISE(ABORT, 'membership funding records are immutable'); END;

-- Replace the flat starting-cash check with the current quote. The quote is read
-- before the new row exists; the new member has no trades, so the AFTER trigger's
-- quote has the same population and records the same amount.
DROP TRIGGER membership_initial_state;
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
