-- Editorial's evidence counts are persisted beside the assessment at output commit. The safe
-- summary stores counted proof only (aggregate and requested locale counts, explicit zeros kept,
-- unknown counts absent, and a bounded blocked-assessment reason). Additive and nullable so
-- historical runs remain readable as unknown.
ALTER TABLE content_job_runs ADD COLUMN editorial_evidence_json TEXT;
