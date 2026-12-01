-- D17: a continuous competition carries one portfolio across NFL seasons.
-- Its ends_at is fixed at the largest exact integer, so existing end-time checks
-- stay valid without rebuilding the referenced competitions table.
ALTER TABLE competitions ADD COLUMN continuous INTEGER NOT NULL DEFAULT 0 CHECK (continuous IN (0, 1));

CREATE TRIGGER continuous_competition_open_ended_insert BEFORE INSERT ON competitions
WHEN NEW.continuous = 1 AND NEW.ends_at <> 9007199254740991
BEGIN SELECT RAISE(ABORT, 'continuous competition has no end time'); END;
CREATE TRIGGER continuous_competition_open_ended_update BEFORE UPDATE OF continuous, ends_at ON competitions
WHEN NEW.continuous = 1 AND NEW.ends_at <> 9007199254740991
BEGIN SELECT RAISE(ABORT, 'continuous competition has no end time'); END;

-- The format is fixed once a weekly settlement has been published.
CREATE TRIGGER competition_format_frozen BEFORE UPDATE OF continuous ON competitions
WHEN NEW.continuous <> OLD.continuous AND EXISTS (
  SELECT 1 FROM price_versions WHERE competition_id = OLD.id AND kind = 'SETTLEMENT' AND status = 'PUBLISHED'
)
BEGIN SELECT RAISE(ABORT, 'competition format is frozen after settlement'); END;

CREATE TRIGGER continuous_competition_no_completion BEFORE UPDATE OF status ON competitions
WHEN NEW.continuous = 1 AND NEW.status = 'COMPLETED'
BEGIN SELECT RAISE(ABORT, 'continuous competition enters the offseason instead of completing'); END;

-- After initialization, the season advances only by one, together with the
-- current period that opens that season.
CREATE TRIGGER competition_season_advance BEFORE UPDATE OF season ON competitions
WHEN NEW.season <> OLD.season AND OLD.status <> 'DRAFT' AND (
  OLD.continuous <> 1 OR NEW.season <> OLD.season + 1 OR NOT EXISTS (
    SELECT 1 FROM market_periods WHERE competition_id = NEW.id AND id = NEW.current_period_id AND season = NEW.season
  )
)
BEGIN SELECT RAISE(ABORT, 'season advances only when its first period opens'); END;
