-- Append-only history also rejects INSERT OR REPLACE, regardless of recursive_triggers.
CREATE TRIGGER competition_settings_no_replace BEFORE INSERT ON competition_settings
WHEN EXISTS (SELECT 1 FROM competition_settings WHERE competition_id = NEW.competition_id AND version = NEW.version)
BEGIN SELECT RAISE(ABORT, 'competition_settings is append-only'); END;
CREATE TRIGGER competition_settings_no_update BEFORE UPDATE ON competition_settings
BEGIN SELECT RAISE(ABORT, 'competition_settings is append-only'); END;
CREATE TRIGGER competition_settings_no_delete BEFORE DELETE ON competition_settings
BEGIN SELECT RAISE(ABORT, 'competition_settings is append-only'); END;

CREATE TRIGGER player_game_stats_no_replace BEFORE INSERT ON player_game_stats
WHEN EXISTS (SELECT 1 FROM player_game_stats WHERE id = NEW.id OR (import_id = NEW.import_id AND player_id = NEW.player_id AND game_id = NEW.game_id))
BEGIN SELECT RAISE(ABORT, 'player_game_stats is append-only'); END;
CREATE TRIGGER player_game_stats_no_update BEFORE UPDATE ON player_game_stats
BEGIN SELECT RAISE(ABORT, 'player_game_stats is append-only'); END;
CREATE TRIGGER player_game_stats_no_delete BEFORE DELETE ON player_game_stats
BEGIN SELECT RAISE(ABORT, 'player_game_stats is append-only'); END;

CREATE TRIGGER period_opening_ownership_no_replace BEFORE INSERT ON period_opening_ownership
WHEN EXISTS (SELECT 1 FROM period_opening_ownership WHERE competition_id = NEW.competition_id AND market_period_id = NEW.market_period_id AND player_id = NEW.player_id)
BEGIN SELECT RAISE(ABORT, 'period_opening_ownership is append-only'); END;
CREATE TRIGGER period_opening_ownership_no_update BEFORE UPDATE ON period_opening_ownership
BEGIN SELECT RAISE(ABORT, 'period_opening_ownership is append-only'); END;
CREATE TRIGGER period_opening_ownership_no_delete BEFORE DELETE ON period_opening_ownership
BEGIN SELECT RAISE(ABORT, 'period_opening_ownership is append-only'); END;

CREATE TRIGGER market_prices_no_replace BEFORE INSERT ON market_prices
WHEN EXISTS (SELECT 1 FROM market_prices WHERE competition_id = NEW.competition_id AND price_version_id = NEW.price_version_id AND player_id = NEW.player_id)
BEGIN SELECT RAISE(ABORT, 'market_prices is append-only'); END;
CREATE TRIGGER market_prices_no_update BEFORE UPDATE ON market_prices
BEGIN SELECT RAISE(ABORT, 'market_prices is append-only'); END;
CREATE TRIGGER market_prices_no_delete BEFORE DELETE ON market_prices
BEGIN SELECT RAISE(ABORT, 'market_prices is append-only'); END;

CREATE TRIGGER settlement_observations_no_replace BEFORE INSERT ON settlement_observations
WHEN EXISTS (SELECT 1 FROM settlement_observations WHERE competition_id = NEW.competition_id AND price_version_id = NEW.price_version_id AND player_id = NEW.player_id AND (observation_order = NEW.observation_order OR stats_revision_id = NEW.stats_revision_id))
BEGIN SELECT RAISE(ABORT, 'settlement_observations is append-only'); END;
CREATE TRIGGER settlement_observations_no_update BEFORE UPDATE ON settlement_observations
BEGIN SELECT RAISE(ABORT, 'settlement_observations is append-only'); END;
CREATE TRIGGER settlement_observations_no_delete BEFORE DELETE ON settlement_observations
BEGIN SELECT RAISE(ABORT, 'settlement_observations is append-only'); END;

CREATE TRIGGER trades_no_replace BEFORE INSERT ON trades
WHEN EXISTS (SELECT 1 FROM trades WHERE id = NEW.id OR (competition_id = NEW.competition_id AND user_id = NEW.user_id AND idempotency_key = NEW.idempotency_key))
BEGIN SELECT RAISE(ABORT, 'trades is append-only'); END;
CREATE TRIGGER trades_no_update BEFORE UPDATE ON trades
BEGIN SELECT RAISE(ABORT, 'trades is append-only'); END;
CREATE TRIGGER trades_no_delete BEFORE DELETE ON trades
BEGIN SELECT RAISE(ABORT, 'trades is append-only'); END;

CREATE TRIGGER cash_ledger_no_replace BEFORE INSERT ON cash_ledger
WHEN EXISTS (SELECT 1 FROM cash_ledger WHERE id = NEW.id OR (trade_id IS NOT NULL AND trade_id = NEW.trade_id) OR (entry_type = 'INITIAL_CREDIT' AND NEW.entry_type = 'INITIAL_CREDIT' AND competition_id = NEW.competition_id AND user_id = NEW.user_id))
BEGIN SELECT RAISE(ABORT, 'cash_ledger is append-only'); END;
CREATE TRIGGER cash_ledger_no_update BEFORE UPDATE ON cash_ledger
BEGIN SELECT RAISE(ABORT, 'cash_ledger is append-only'); END;
CREATE TRIGGER cash_ledger_no_delete BEFORE DELETE ON cash_ledger
BEGIN SELECT RAISE(ABORT, 'cash_ledger is append-only'); END;

CREATE TRIGGER portfolio_snapshots_no_replace BEFORE INSERT ON portfolio_snapshots
WHEN EXISTS (SELECT 1 FROM portfolio_snapshots WHERE competition_id = NEW.competition_id AND price_version_id = NEW.price_version_id AND user_id = NEW.user_id)
BEGIN SELECT RAISE(ABORT, 'portfolio_snapshots is append-only'); END;
CREATE TRIGGER portfolio_snapshots_no_update BEFORE UPDATE ON portfolio_snapshots
BEGIN SELECT RAISE(ABORT, 'portfolio_snapshots is append-only'); END;
CREATE TRIGGER portfolio_snapshots_no_delete BEFORE DELETE ON portfolio_snapshots
BEGIN SELECT RAISE(ABORT, 'portfolio_snapshots is append-only'); END;

CREATE TRIGGER audit_logs_no_replace BEFORE INSERT ON audit_logs
WHEN EXISTS (SELECT 1 FROM audit_logs WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;


CREATE TRIGGER membership_initial_state BEFORE INSERT ON competition_members
BEGIN
  SELECT RAISE(ABORT, 'membership already exists')
    WHERE EXISTS (SELECT 1 FROM competition_members WHERE id = NEW.id OR (competition_id = NEW.competition_id AND user_id = NEW.user_id));
  SELECT RAISE(ABORT, 'membership must start at zero before ledger credit')
    WHERE NEW.cash_balance_cents <> 0;
  SELECT RAISE(ABORT, 'invalid starting settings')
    WHERE NOT EXISTS (
      SELECT 1 FROM competition_settings s JOIN competitions c ON c.id = s.competition_id AND c.active_settings_version = s.version
      WHERE s.competition_id = NEW.competition_id AND s.version = NEW.settings_version AND s.starting_cash_cents = NEW.starting_cash_cents
    );
END;

CREATE TRIGGER membership_funding AFTER INSERT ON competition_members
BEGIN
  INSERT INTO cash_ledger (id, competition_id, user_id, entry_type, amount_cents, created_at)
  VALUES ('initial:' || NEW.id, NEW.competition_id, NEW.user_id, 'INITIAL_CREDIT', NEW.starting_cash_cents, NEW.joined_at);
END;

CREATE TRIGGER membership_identity_immutable BEFORE UPDATE OF id, competition_id, user_id, settings_version, starting_cash_cents, joined_at ON competition_members
BEGIN SELECT RAISE(ABORT, 'membership identity and starting credit are immutable'); END;
CREATE TRIGGER membership_no_delete BEFORE DELETE ON competition_members
BEGIN SELECT RAISE(ABORT, 'memberships cannot be deleted'); END;

CREATE TRIGGER ledger_validate_entry BEFORE INSERT ON cash_ledger
BEGIN
  SELECT RAISE(ABORT, 'starting credit does not match membership')
    WHERE NEW.entry_type = 'INITIAL_CREDIT' AND NOT EXISTS (
      SELECT 1 FROM competition_members WHERE competition_id = NEW.competition_id AND user_id = NEW.user_id AND starting_cash_cents = NEW.amount_cents
    );
  SELECT RAISE(ABORT, 'ledger entry does not match trade')
    WHERE NEW.entry_type = 'TRADE' AND NOT EXISTS (
      SELECT 1 FROM trades WHERE id = NEW.trade_id AND competition_id = NEW.competition_id AND user_id = NEW.user_id
      AND NEW.amount_cents = CASE trade_type WHEN 'BUY' THEN -total_amount_cents ELSE total_amount_cents END
    );
END;

-- The ledger owns the cash projection. Step 7 must not also adjust cash manually.
CREATE TRIGGER ledger_apply_cash AFTER INSERT ON cash_ledger
BEGIN
  UPDATE competition_members SET cash_balance_cents = cash_balance_cents + NEW.amount_cents
  WHERE competition_id = NEW.competition_id AND user_id = NEW.user_id;
END;
CREATE TRIGGER cash_matches_ledger BEFORE UPDATE OF cash_balance_cents ON competition_members
WHEN NEW.cash_balance_cents <> COALESCE((SELECT SUM(amount_cents) FROM cash_ledger WHERE competition_id = NEW.competition_id AND user_id = NEW.user_id), 0)
BEGIN SELECT RAISE(ABORT, 'cash must match the ledger'); END;

CREATE TRIGGER stats_require_staging_import BEFORE INSERT ON player_game_stats
WHEN NOT EXISTS (SELECT 1 FROM data_imports WHERE id = NEW.import_id AND status = 'STAGING')
BEGIN SELECT RAISE(ABORT, 'statistics require a staging import'); END;
CREATE TRIGGER completed_import_no_update BEFORE UPDATE ON data_imports WHEN OLD.status = 'COMPLETE'
BEGIN SELECT RAISE(ABORT, 'completed import is immutable'); END;
CREATE TRIGGER completed_import_no_delete BEFORE DELETE ON data_imports WHEN OLD.status = 'COMPLETE'
BEGIN SELECT RAISE(ABORT, 'completed import is immutable'); END;
CREATE TRIGGER import_no_replace BEFORE INSERT ON data_imports
WHEN EXISTS (SELECT 1 FROM data_imports WHERE id = NEW.id OR (provider = NEW.provider AND source_checksum = NEW.source_checksum AND schema_version = NEW.schema_version))
BEGIN SELECT RAISE(ABORT, 'import identity already exists'); END;

CREATE TRIGGER opening_ownership_guard BEFORE INSERT ON period_opening_ownership
BEGIN
  SELECT RAISE(ABORT, 'opening ownership is sealed or period is not draft')
    WHERE NOT EXISTS (SELECT 1 FROM market_periods WHERE competition_id = NEW.competition_id AND id = NEW.market_period_id AND status = 'DRAFT' AND opening_snapshot_sealed_at IS NULL);
  SELECT RAISE(ABORT, 'first-period opening ownership must be zero')
    WHERE NEW.quantity <> 0 AND EXISTS (SELECT 1 FROM market_periods WHERE competition_id = NEW.competition_id AND id = NEW.market_period_id AND period_number = 1);
END;
CREATE TRIGGER opening_seal_immutable BEFORE UPDATE OF opening_snapshot_sealed_at ON market_periods
WHEN OLD.opening_snapshot_sealed_at IS NOT NULL AND NEW.opening_snapshot_sealed_at IS NOT OLD.opening_snapshot_sealed_at
BEGIN SELECT RAISE(ABORT, 'opening snapshot seal is immutable'); END;
CREATE TRIGGER opening_seal_complete BEFORE UPDATE OF opening_snapshot_sealed_at ON market_periods
WHEN OLD.opening_snapshot_sealed_at IS NULL AND NEW.opening_snapshot_sealed_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'opening snapshot is incomplete')
    WHERE NEW.status <> 'DRAFT' OR
      (SELECT COUNT(*) FROM period_opening_ownership WHERE competition_id = NEW.competition_id AND market_period_id = NEW.id) <>
      (SELECT COUNT(*) FROM competition_players WHERE competition_id = NEW.competition_id);
END;
CREATE TRIGGER opening_price_immutable BEFORE UPDATE OF opening_price_version_id ON market_periods
WHEN OLD.status <> 'DRAFT' AND NEW.opening_price_version_id IS NOT OLD.opening_price_version_id
BEGIN SELECT RAISE(ABORT, 'opening price version is immutable after draft'); END;
CREATE TRIGGER period_open_requires_setup BEFORE UPDATE OF status ON market_periods
WHEN NEW.status = 'OPEN'
BEGIN
  SELECT RAISE(ABORT, 'market requires active competition and published prices')
    WHERE NOT EXISTS (SELECT 1 FROM competitions WHERE id = NEW.competition_id AND status = 'ACTIVE')
    OR NEW.opening_snapshot_sealed_at IS NULL
    OR NOT EXISTS (SELECT 1 FROM price_versions WHERE competition_id = NEW.competition_id AND id = NEW.opening_price_version_id AND status = 'PUBLISHED');
END;
CREATE TRIGGER period_insert_draft BEFORE INSERT ON market_periods
WHEN NEW.status <> 'DRAFT' OR NEW.opening_snapshot_sealed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'new period must be an unsealed draft'); END;
CREATE TRIGGER completed_competition_no_reopen BEFORE UPDATE OF status ON competitions
WHEN OLD.status IN ('COMPLETED', 'ARCHIVED') AND NEW.status NOT IN ('COMPLETED', 'ARCHIVED')
BEGIN SELECT RAISE(ABORT, 'completed competition cannot reopen'); END;
CREATE TRIGGER active_price_requires_publication BEFORE UPDATE OF active_price_version_id ON competitions
WHEN NEW.active_price_version_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM price_versions WHERE competition_id = NEW.id AND id = NEW.active_price_version_id AND status = 'PUBLISHED'
)
BEGIN SELECT RAISE(ABORT, 'active price version must be published'); END;
CREATE TRIGGER competition_insert_draft BEFORE INSERT ON competitions
WHEN NEW.status <> 'DRAFT' OR NEW.current_period_id IS NOT NULL OR NEW.active_price_version_id IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'competition must start as draft without published pointers'); END;

CREATE TRIGGER market_prices_staging_only BEFORE INSERT ON market_prices
WHEN NOT EXISTS (SELECT 1 FROM price_versions WHERE competition_id = NEW.competition_id AND id = NEW.price_version_id AND status = 'STAGED')
BEGIN SELECT RAISE(ABORT, 'price version is not staged'); END;

CREATE TRIGGER settlement_observations_staging_only BEFORE INSERT ON settlement_observations
WHEN NOT EXISTS (SELECT 1 FROM price_versions WHERE competition_id = NEW.competition_id AND id = NEW.price_version_id AND status = 'STAGED')
BEGIN SELECT RAISE(ABORT, 'price version is not staged'); END;

CREATE TRIGGER portfolio_snapshots_staging_only BEFORE INSERT ON portfolio_snapshots
WHEN NOT EXISTS (SELECT 1 FROM price_versions WHERE competition_id = NEW.competition_id AND id = NEW.price_version_id AND status = 'STAGED')
BEGIN SELECT RAISE(ABORT, 'price version is not staged'); END;

CREATE TRIGGER observations_require_complete_import BEFORE INSERT ON settlement_observations
WHEN NOT EXISTS (
  SELECT 1 FROM player_game_stats s JOIN data_imports i ON i.id = s.import_id
  WHERE s.id = NEW.stats_revision_id AND s.player_id = NEW.player_id AND i.status = 'COMPLETE'
)
BEGIN SELECT RAISE(ABORT, 'settlement observation requires completed import'); END;
CREATE TRIGGER price_versions_no_replace BEFORE INSERT ON price_versions
WHEN EXISTS (SELECT 1 FROM price_versions WHERE id = NEW.id OR (settlement_run_id IS NOT NULL AND settlement_run_id = NEW.settlement_run_id))
BEGIN SELECT RAISE(ABORT, 'price version identity already exists'); END;
CREATE TRIGGER price_version_identity_immutable BEFORE UPDATE OF id, competition_id, kind, market_period_id, settlement_run_id, settings_version ON price_versions
BEGIN SELECT RAISE(ABORT, 'price version identity is immutable'); END;
CREATE TRIGGER published_prices_no_update BEFORE UPDATE ON price_versions WHEN OLD.status = 'PUBLISHED'
BEGIN SELECT RAISE(ABORT, 'published price version is immutable'); END;
CREATE TRIGGER published_prices_no_delete BEFORE DELETE ON price_versions WHEN OLD.status = 'PUBLISHED'
BEGIN SELECT RAISE(ABORT, 'published price version is immutable'); END;
CREATE TRIGGER settlement_runs_no_replace BEFORE INSERT ON settlement_runs
WHEN EXISTS (SELECT 1 FROM settlement_runs WHERE id = NEW.id OR (competition_id = NEW.competition_id AND market_period_id = NEW.market_period_id AND input_fingerprint = NEW.input_fingerprint))
BEGIN SELECT RAISE(ABORT, 'settlement identity already exists'); END;
CREATE TRIGGER settlement_identity_immutable BEFORE UPDATE OF id, competition_id, market_period_id, settings_version, input_fingerprint ON settlement_runs
BEGIN SELECT RAISE(ABORT, 'settlement identity is immutable'); END;
CREATE TRIGGER published_settlement_no_update BEFORE UPDATE ON settlement_runs WHEN OLD.status = 'PUBLISHED'
BEGIN SELECT RAISE(ABORT, 'published settlement is immutable'); END;
CREATE TRIGGER published_settlement_no_delete BEFORE DELETE ON settlement_runs WHEN OLD.status = 'PUBLISHED'
BEGIN SELECT RAISE(ABORT, 'published settlement is immutable'); END;
CREATE TRIGGER trade_requires_published_price BEFORE INSERT ON trades
WHEN NOT EXISTS (SELECT 1 FROM price_versions WHERE competition_id = NEW.competition_id AND id = NEW.price_version_id AND status = 'PUBLISHED')
BEGIN SELECT RAISE(ABORT, 'trade requires published prices'); END;

CREATE TRIGGER period_no_replace BEFORE INSERT ON market_periods
WHEN EXISTS (SELECT 1 FROM market_periods WHERE id = NEW.id OR
  (competition_id = NEW.competition_id AND (period_number = NEW.period_number OR (season = NEW.season AND week = NEW.week))))
BEGIN SELECT RAISE(ABORT, 'period identity already exists'); END;
CREATE TRIGGER period_identity_immutable BEFORE UPDATE OF id, competition_id, period_number, season, week ON market_periods
BEGIN SELECT RAISE(ABORT, 'period identity is immutable'); END;
CREATE TRIGGER period_settings_frozen BEFORE UPDATE OF settings_version ON market_periods
WHEN OLD.status <> 'DRAFT' OR OLD.opening_snapshot_sealed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'period settings are frozen'); END;
CREATE TRIGGER completed_period_no_reopen BEFORE UPDATE OF status ON market_periods
WHEN OLD.status = 'COMPLETED' AND NEW.status <> 'COMPLETED'
BEGIN SELECT RAISE(ABORT, 'completed period cannot reopen'); END;
CREATE TRIGGER competition_no_replace BEFORE INSERT ON competitions
WHEN EXISTS (SELECT 1 FROM competitions WHERE id = NEW.id OR (join_code_hash IS NOT NULL AND join_code_hash = NEW.join_code_hash))
BEGIN SELECT RAISE(ABORT, 'competition identity already exists'); END;
CREATE TRIGGER competition_completion_requires_closed_market BEFORE UPDATE OF status ON competitions
WHEN NEW.status IN ('COMPLETED', 'ARCHIVED') AND EXISTS (
  SELECT 1 FROM market_periods WHERE competition_id = NEW.id AND status = 'OPEN'
)
BEGIN SELECT RAISE(ABORT, 'close the market before completing the competition'); END;
CREATE TRIGGER price_version_starts_staged BEFORE INSERT ON price_versions
WHEN NEW.status <> 'STAGED' OR NEW.published_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'new price version must start staged'); END;
CREATE TRIGGER settlement_starts_preparing BEFORE INSERT ON settlement_runs
WHEN NEW.status <> 'PREPARING' OR NEW.published_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'new settlement must start preparing'); END;
CREATE TRIGGER import_starts_staging BEFORE INSERT ON data_imports
WHEN NEW.status <> 'STAGING' OR NEW.completed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'new import must start staging'); END;
