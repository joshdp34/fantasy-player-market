-- Simulated users created by the local simulation script. They never sign in
-- through Google and must not exist in hosted environments.
ALTER TABLE users ADD COLUMN is_sim INTEGER NOT NULL DEFAULT 0 CHECK (is_sim IN (0, 1));
