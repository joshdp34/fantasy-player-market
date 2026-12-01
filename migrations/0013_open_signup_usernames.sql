-- D19: open sign-up with public usernames.
-- A username is 3-20 letters, digits or underscores and starts with a letter.
-- Uniqueness ignores case. Rankings show it in place of the Google profile name.
ALTER TABLE users ADD COLUMN username TEXT CHECK (
  username IS NULL OR (
    length(username) BETWEEN 3 AND 20
    AND username GLOB '[A-Za-z]*'
    AND NOT username GLOB '*[^A-Za-z0-9_]*'
  )
);
CREATE UNIQUE INDEX users_username_unique ON users(username COLLATE NOCASE) WHERE username IS NOT NULL;

-- A username is required before joining; it cannot be removed afterward.
CREATE TRIGGER membership_requires_username BEFORE INSERT ON competition_members
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND username IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'choose a username before joining'); END;
CREATE TRIGGER username_not_removed BEFORE UPDATE OF username ON users
WHEN OLD.username IS NOT NULL AND NEW.username IS NULL
BEGIN SELECT RAISE(ABORT, 'a username cannot be removed'); END;

-- Members join directly while enrollment is enabled. Join codes and
-- administrator approval end; earlier requests remain for audit.
UPDATE competitions SET join_code_hash = NULL WHERE join_code_hash IS NOT NULL;
CREATE TRIGGER join_codes_retired BEFORE UPDATE OF join_code_hash ON competitions
WHEN NEW.join_code_hash IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'join codes are retired; enable enrollment instead'); END;
CREATE TRIGGER membership_requests_retired BEFORE INSERT ON membership_requests
BEGIN SELECT RAISE(ABORT, 'membership requests are retired; members join directly'); END;
