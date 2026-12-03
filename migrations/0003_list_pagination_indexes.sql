-- Query indexes for filtered, newest-first requisition and application lists.
-- The unique(job_id, candidate_id) constraint already supplies the leading job_id
-- index, while this index also supports global updated_at ordering.
CREATE INDEX IF NOT EXISTS idx_jobs_created
  ON job_requisitions (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_applications_stage_updated
  ON candidate_applications (stage, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_applications_updated
  ON candidate_applications (updated_at DESC);
