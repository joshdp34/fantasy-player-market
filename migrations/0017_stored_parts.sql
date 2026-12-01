-- Hosted D1 limits a string or row to 2,000,000 bytes. Frozen initialization,
-- preview and settlement results can exceed that, so their full JSON is kept in
-- ordered immutable parts of at most 400,000 characters (1.6 MB at 4 bytes per
-- character). The original row keeps a small index with the fields SQL reads
-- and {"stored":{"parts":n}}. This migration converts existing rows.
CREATE TABLE stored_parts (
  kind TEXT NOT NULL CHECK(kind IN ('INITIALIZATION','INITIALIZATION_PREVIEW','SETTLEMENT_RESULT')),
  owner_id TEXT NOT NULL,
  part_index INTEGER NOT NULL CHECK(part_index>=0),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 400000),
  PRIMARY KEY(kind,owner_id,part_index)
) STRICT;
CREATE TRIGGER stored_parts_no_update BEFORE UPDATE ON stored_parts BEGIN SELECT RAISE(ABORT,'stored parts are immutable'); END;
CREATE TRIGGER stored_parts_no_delete BEFORE DELETE ON stored_parts BEGIN SELECT RAISE(ABORT,'stored parts are immutable'); END;

WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<999)
INSERT INTO stored_parts(kind,owner_id,part_index,body)
SELECT 'INITIALIZATION',m.competition_id,n.i,substr(m.body_json,n.i*400000+1,400000)
FROM market_initializations m JOIN n ON n.i*400000<length(m.body_json)
WHERE json_extract(m.body_json,'$.stored') IS NULL;
DROP TRIGGER initialization_no_update;
UPDATE market_initializations SET body_json=json_object(
  'snapshot',json_object(
    'snapshotId',json_extract(body_json,'$.snapshot.snapshotId'),
    'eligiblePool',json(json_extract(body_json,'$.snapshot.eligiblePool')),
    'prices',json((SELECT json_group_array(json_object('playerId',json_extract(p.value,'$.playerId'))) FROM json_each(body_json,'$.snapshot.prices') p)),
    'positionalMedians',json((SELECT json_group_array(json_object('position',json_extract(m.value,'$.position'),'performanceRating',json_extract(m.value,'$.performanceRating'))) FROM json_each(body_json,'$.snapshot.positionalMedians') m))),
  'stored',json_object('parts',(SELECT COUNT(*) FROM stored_parts s WHERE s.kind='INITIALIZATION' AND s.owner_id=market_initializations.competition_id)))
WHERE json_extract(body_json,'$.stored') IS NULL;
CREATE TRIGGER initialization_no_update BEFORE UPDATE ON market_initializations BEGIN SELECT RAISE(ABORT,'initialization is immutable'); END;

WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<999)
INSERT INTO stored_parts(kind,owner_id,part_index,body)
SELECT 'INITIALIZATION_PREVIEW',v.id,n.i,substr(v.result_json,n.i*400000+1,400000)
FROM initialization_previews v JOIN n ON n.i*400000<length(v.result_json)
WHERE json_extract(v.result_json,'$.stored') IS NULL;
DROP TRIGGER initialization_preview_no_update;
UPDATE initialization_previews SET result_json=json_object(
  'request',json_object('week',json_extract(result_json,'$.request.week')),
  'cutoff',json_extract(result_json,'$.cutoff'),
  'expires',json_extract(result_json,'$.expires'),
  'playerCount',json_array_length(result_json,'$.snapshot.prices'),
  'stored',json_object('parts',(SELECT COUNT(*) FROM stored_parts s WHERE s.kind='INITIALIZATION_PREVIEW' AND s.owner_id=initialization_previews.id)))
WHERE json_extract(result_json,'$.stored') IS NULL;
CREATE TRIGGER initialization_preview_no_update BEFORE UPDATE ON initialization_previews BEGIN SELECT RAISE(ABORT,'initialization preview is immutable'); END;

WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<999)
INSERT INTO stored_parts(kind,owner_id,part_index,body)
SELECT 'SETTLEMENT_RESULT',s.run_id,n.i,substr(s.result_json,n.i*400000+1,400000)
FROM settlement_inputs s JOIN n ON n.i*400000<length(s.result_json)
WHERE json_extract(s.result_json,'$.stored') IS NULL;
DROP TRIGGER settlement_inputs_no_update;
UPDATE settlement_inputs SET result_json=json_object(
  'stored',json_object('parts',(SELECT COUNT(*) FROM stored_parts s WHERE s.kind='SETTLEMENT_RESULT' AND s.owner_id=settlement_inputs.run_id)))
WHERE json_extract(result_json,'$.stored') IS NULL;
CREATE TRIGGER settlement_inputs_no_update BEFORE UPDATE ON settlement_inputs BEGIN SELECT RAISE(ABORT,'settlement inputs are immutable'); END;
