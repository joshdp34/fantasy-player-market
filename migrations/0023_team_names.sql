-- Display names for teams that players' `team` columns hold as provider IDs.
-- Basketball players carry ESPN team IDs (D33); the NCAAM schedule import
-- supplies each team's short name and abbreviation. A team without a row is
-- shown by its stored code. This is a display projection: no settlement,
-- trade or import evidence reads it.
CREATE TABLE team_names (
  league TEXT NOT NULL CHECK (league IN ('NFL', 'NCAAM')),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 40),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  abbreviation TEXT CHECK (abbreviation IS NULL OR length(abbreviation) BETWEEN 1 AND 12),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (league, team_id)
) STRICT;
