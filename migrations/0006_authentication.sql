CREATE TABLE oauth_login_attempts (
  state_hash TEXT PRIMARY KEY NOT NULL CHECK (length(state_hash)=64),
  browser_hash TEXT NOT NULL CHECK (length(browser_hash)=64),
  code_verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX oauth_attempt_expiry ON oauth_login_attempts(expires_at);

CREATE TABLE auth_rate_limits (
  scope TEXT NOT NULL,
  key_hash TEXT NOT NULL CHECK (length(key_hash)=64),
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL CHECK (hits > 0),
  PRIMARY KEY(scope,key_hash,window_start)
) STRICT;

CREATE TABLE used_turnstile_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL CHECK (length(token_hash)=64),
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX turnstile_token_expiry ON used_turnstile_tokens(expires_at);

CREATE TABLE administrator_bootstrap (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  user_id TEXT NOT NULL REFERENCES users(id),
  completed_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER administrator_bootstrap_no_replace BEFORE INSERT ON administrator_bootstrap
WHEN EXISTS(SELECT 1 FROM administrator_bootstrap)
BEGIN SELECT RAISE(ABORT,'administrator bootstrap already completed'); END;
CREATE TRIGGER administrator_bootstrap_no_update BEFORE UPDATE ON administrator_bootstrap
BEGIN SELECT RAISE(ABORT,'administrator bootstrap is immutable'); END;
CREATE TRIGGER administrator_bootstrap_no_delete BEFORE DELETE ON administrator_bootstrap
BEGIN SELECT RAISE(ABORT,'administrator bootstrap is immutable'); END;
