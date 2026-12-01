CREATE TABLE import_chunks (
  import_id TEXT NOT NULL REFERENCES data_imports(id),
  chunk_index INTEGER NOT NULL CHECK (chunk_index BETWEEN 0 AND 47),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  body_json TEXT NOT NULL CHECK (json_valid(body_json)),
  PRIMARY KEY (import_id, chunk_index)
) STRICT;

CREATE TABLE import_records (
  import_id TEXT NOT NULL REFERENCES data_imports(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  body_json TEXT NOT NULL CHECK (json_valid(body_json)),
  PRIMARY KEY (import_id, player_id)
) STRICT;

CREATE TABLE import_receipts (
  import_id TEXT PRIMARY KEY NOT NULL REFERENCES data_imports(id),
  credential_actor TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('AUTOMATIC','MANUAL')),
  issues_json TEXT NOT NULL CHECK (json_valid(issues_json)),
  accepted_at INTEGER NOT NULL
) STRICT;

CREATE TRIGGER import_chunks_staging BEFORE INSERT ON import_chunks
WHEN NOT EXISTS (SELECT 1 FROM data_imports WHERE id=NEW.import_id AND status='STAGING')
BEGIN SELECT RAISE(ABORT,'chunks require a staging import'); END;
CREATE TRIGGER import_chunks_no_replace BEFORE INSERT ON import_chunks
WHEN EXISTS (SELECT 1 FROM import_chunks WHERE import_id=NEW.import_id AND chunk_index=NEW.chunk_index)
BEGIN SELECT RAISE(ABORT,'chunk already exists'); END;
CREATE TRIGGER import_chunks_no_update BEFORE UPDATE ON import_chunks
BEGIN SELECT RAISE(ABORT,'chunks are immutable'); END;
CREATE TRIGGER import_chunks_no_delete BEFORE DELETE ON import_chunks
BEGIN SELECT RAISE(ABORT,'chunks are immutable'); END;

CREATE TRIGGER import_records_staging BEFORE INSERT ON import_records
WHEN NOT EXISTS (SELECT 1 FROM data_imports WHERE id=NEW.import_id AND status='STAGING')
BEGIN SELECT RAISE(ABORT,'records require a staging import'); END;
CREATE TRIGGER import_records_no_replace BEFORE INSERT ON import_records
WHEN EXISTS (SELECT 1 FROM import_records WHERE import_id=NEW.import_id AND player_id=NEW.player_id)
BEGIN SELECT RAISE(ABORT,'record already exists'); END;
CREATE TRIGGER import_records_no_update BEFORE UPDATE ON import_records
BEGIN SELECT RAISE(ABORT,'import records are immutable'); END;
CREATE TRIGGER import_records_no_delete BEFORE DELETE ON import_records
BEGIN SELECT RAISE(ABORT,'import records are immutable'); END;

CREATE TRIGGER import_receipts_staging BEFORE INSERT ON import_receipts
WHEN NOT EXISTS (SELECT 1 FROM data_imports WHERE id=NEW.import_id AND status='STAGING')
BEGIN SELECT RAISE(ABORT,'receipt requires a staging import'); END;
CREATE TRIGGER import_receipts_no_replace BEFORE INSERT ON import_receipts
WHEN EXISTS (SELECT 1 FROM import_receipts WHERE import_id=NEW.import_id)
BEGIN SELECT RAISE(ABORT,'receipt already exists'); END;
CREATE TRIGGER import_receipts_no_update BEFORE UPDATE ON import_receipts
BEGIN SELECT RAISE(ABORT,'import receipts are immutable'); END;
CREATE TRIGGER import_receipts_no_delete BEFORE DELETE ON import_receipts
BEGIN SELECT RAISE(ABORT,'import receipts are immutable'); END;

-- Legacy fixtures/imports use other schema identifiers. The v1 upload protocol must seal fully.
CREATE TRIGGER import_v1_complete_guard BEFORE UPDATE OF status ON data_imports
WHEN NEW.status='COMPLETE' AND NEW.schema_version='fpm-nflverse-v1'
BEGIN
  SELECT RAISE(ABORT,'import receipt missing') WHERE NOT EXISTS (SELECT 1 FROM import_receipts WHERE import_id=NEW.id);
  SELECT RAISE(ABORT,'import chunks missing') WHERE
    (SELECT COUNT(*) FROM import_chunks WHERE import_id=NEW.id) <> json_array_length(NEW.manifest_json,'$.chunks');
  SELECT RAISE(ABORT,'import records missing') WHERE
    (SELECT COUNT(*) FROM import_records WHERE import_id=NEW.id) <> NEW.row_count;
END;
