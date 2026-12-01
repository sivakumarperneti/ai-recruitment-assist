PRAGMA foreign_keys = ON;

-- 1. Job requisitions (supports multiple open roles, weights, and sourcing metadata)
CREATE TABLE IF NOT EXISTS job_requisitions (
  id TEXT PRIMARY KEY,
  req_code TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  client_name TEXT DEFAULT '',
  department TEXT DEFAULT 'Engineering',
  location TEXT DEFAULT '',
  work_mode TEXT NOT NULL DEFAULT 'hybrid'
    CHECK (work_mode IN ('remote', 'hybrid', 'onsite')),
  employment_type TEXT NOT NULL DEFAULT 'full_time'
    CHECK (employment_type IN ('full_time', 'contract', 'c2h', 'part_time')),
  min_exp_years REAL DEFAULT 0,
  max_exp_years REAL,
  max_notice_days INTEGER,
  budget_min INTEGER,
  budget_max INTEGER,
  currency TEXT DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('draft', 'open', 'on_hold', 'closed', 'cancelled')),
  raw_jd_text TEXT NOT NULL,
  parsed_jd_json TEXT NOT NULL DEFAULT '{}',
  weight_mandatory INTEGER NOT NULL DEFAULT 50,
  weight_preferred INTEGER NOT NULL DEFAULT 15,
  weight_experience INTEGER NOT NULL DEFAULT 20,
  weight_role_fit INTEGER NOT NULL DEFAULT 15,
  created_by TEXT DEFAULT 'recruiter',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_created
  ON job_requisitions (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_jobs_client
  ON job_requisitions (client_name);

-- 2. Candidate profiles (deduplicated master profile + structured IT screening fields)
CREATE TABLE IF NOT EXISTS candidates (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  linkedin_url TEXT DEFAULT '',
  contact_hash TEXT DEFAULT '',
  current_location TEXT DEFAULT '',
  preferred_locations TEXT DEFAULT '[]',
  current_title TEXT DEFAULT '',
  current_employer TEXT DEFAULT '',
  total_exp_years REAL,
  relevant_exp_years REAL,
  notice_period_days INTEGER,
  current_ctc INTEGER,
  expected_ctc INTEGER,
  compensation_currency TEXT DEFAULT 'INR',
  resume_filename TEXT DEFAULT '',
  resume_source_type TEXT DEFAULT 'text'
    CHECK (resume_source_type IN ('pdf', 'docx', 'image', 'ocr_pdf', 'url', 'text')),
  resume_r2_key TEXT DEFAULT '',
  resume_text TEXT NOT NULL,
  experience_timeline_json TEXT NOT NULL DEFAULT '[]',
  blind_screening_enabled INTEGER NOT NULL DEFAULT 0
    CHECK (blind_screening_enabled IN (0, 1)),
  consent_recorded INTEGER NOT NULL DEFAULT 0
    CHECK (consent_recorded IN (0, 1)),
  consent_notes TEXT DEFAULT '',
  retain_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_candidates_contact_hash
  ON candidates (contact_hash);

CREATE INDEX IF NOT EXISTS idx_candidates_email
  ON candidates (email);

CREATE INDEX IF NOT EXISTS idx_candidates_notice_exp
  ON candidates (notice_period_days, total_exp_years);

-- 3. Pipeline applications (links a candidate to a job requisition + AI evaluation + stage)
CREATE TABLE IF NOT EXISTS candidate_applications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES job_requisitions(id) ON DELETE CASCADE,
  candidate_id TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  stage TEXT NOT NULL DEFAULT 'sourced'
    CHECK (stage IN (
      'sourced',
      'screened',
      'submitted_to_client',
      'l1_interview',
      'l2_interview',
      'offer_stage',
      'joined',
      'backup',
      'rejected',
      'withdrawn'
    )),
  ai_provider TEXT DEFAULT '',
  ai_score INTEGER CHECK (ai_score IS NULL OR (ai_score >= 0 AND ai_score <= 100)),
  ai_verdict TEXT NOT NULL DEFAULT 'Not scored'
    CHECK (ai_verdict IN ('Process', 'Backup', 'Reject', 'Not scored')),
  ai_verdict_label TEXT DEFAULT '',
  human_score_override INTEGER CHECK (human_score_override IS NULL OR (human_score_override >= 0 AND human_score_override <= 100)),
  human_decision TEXT DEFAULT ''
    CHECK (human_decision IN ('', 'shortlist', 'hold', 'reject', 'advance')),
  knockout_flags_json TEXT NOT NULL DEFAULT '[]',
  analysis_json TEXT NOT NULL DEFAULT '{}',
  recruiter_notes TEXT DEFAULT '',
  rejection_reason TEXT DEFAULT '',
  stage_updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (job_id, candidate_id)
);

CREATE INDEX IF NOT EXISTS idx_applications_job_stage_score
  ON candidate_applications (job_id, stage, ai_score DESC);

CREATE INDEX IF NOT EXISTS idx_applications_candidate
  ON candidate_applications (candidate_id, created_at DESC);

-- 4. Stage & interview activity log per application (timeline of human & workflow actions)
CREATE TABLE IF NOT EXISTS application_stage_history (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES candidate_applications(id) ON DELETE CASCADE,
  from_stage TEXT DEFAULT '',
  to_stage TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'recruiter',
  notes TEXT DEFAULT '',
  changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_stage_history_app
  ON application_stage_history (application_id, changed_at DESC);

-- 5. Immutable audit log (tracks AI runs, overrides, stage changes, exports, and deletes)
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('job', 'candidate', 'application', 'settings', 'export')),
  entity_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity
  ON audit_logs (entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created
  ON audit_logs (created_at DESC);
