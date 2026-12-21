-- Per-item warnings on an ingestion batch item result (docs/INGESTION-API.md).
--
-- Example: `["unknown_place_id"]` when an accepted listing's place_id matches no published
-- places row on the receiving site. Additive; existing rows stay valid with no warnings.

ALTER TABLE ingest_batch_items ADD COLUMN warnings_json TEXT;
