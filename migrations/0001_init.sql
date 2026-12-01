CREATE TABLE IF NOT EXISTS candidates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  current_ctc TEXT NOT NULL DEFAULT '',
  expected_ctc TEXT NOT NULL DEFAULT '',
  notice_period TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  total_experience TEXT NOT NULL DEFAULT '',
  relevant_experience TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  profile_url TEXT NOT NULL DEFAULT '',
  role_fit TEXT NOT NULL DEFAULT '',
  score INTEGER NOT NULL DEFAULT 0,
  verdict TEXT NOT NULL DEFAULT 'Backup',
  rationale TEXT NOT NULL DEFAULT '',
  jd TEXT NOT NULL,
  resume TEXT NOT NULL,
  analysis_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS candidates_created_at_idx ON candidates(created_at DESC);
CREATE INDEX IF NOT EXISTS candidates_score_idx ON candidates(score DESC);
CREATE INDEX IF NOT EXISTS candidates_email_idx ON candidates(email);
