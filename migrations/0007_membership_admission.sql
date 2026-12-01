CREATE TABLE competition_enrollment (
  competition_id TEXT PRIMARY KEY NOT NULL REFERENCES competitions(id),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL REFERENCES users(id)
) STRICT;

CREATE TABLE membership_requests (
  id TEXT PRIMARY KEY NOT NULL,
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED')),
  requested_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT REFERENCES users(id),
  reason TEXT,
  UNIQUE(competition_id,user_id),
  CHECK((status='PENDING' AND reviewed_at IS NULL AND reviewed_by IS NULL) OR (status<>'PENDING' AND reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL))
) STRICT;
CREATE INDEX membership_requests_pending ON membership_requests(competition_id,status,requested_at);
CREATE TRIGGER membership_request_identity_immutable BEFORE UPDATE OF id,competition_id,user_id,requested_at ON membership_requests
BEGIN SELECT RAISE(ABORT,'membership request identity is immutable'); END;
CREATE TRIGGER membership_request_decision_immutable BEFORE UPDATE ON membership_requests WHEN OLD.status<>'PENDING'
BEGIN SELECT RAISE(ABORT,'membership decision is immutable'); END;
CREATE TRIGGER membership_request_no_replace BEFORE INSERT ON membership_requests
WHEN EXISTS(SELECT 1 FROM membership_requests WHERE id=NEW.id OR (competition_id=NEW.competition_id AND user_id=NEW.user_id))
BEGIN SELECT RAISE(ABORT,'membership request already exists'); END;
CREATE TRIGGER membership_request_no_delete BEFORE DELETE ON membership_requests
BEGIN SELECT RAISE(ABORT,'membership requests are retained for audit'); END;
