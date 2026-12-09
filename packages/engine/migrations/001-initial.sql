CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repo_path TEXT NOT NULL UNIQUE,
  default_branch TEXT NOT NULL,
  harness TEXT NOT NULL,
  settings_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  kind TEXT NOT NULL,
  process_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 2,
  ticket_json TEXT,
  input_json TEXT,
  spec_md TEXT,
  spec_frozen_hash TEXT,
  spec_frozen_at TEXT,
  worktree_path TEXT,
  branch TEXT,
  base_ref TEXT,
  pr_json TEXT,
  agent_json TEXT,
  fix_rounds INTEGER NOT NULL DEFAULT 0,
  red_rounds INTEGER NOT NULL DEFAULT 0,
  last_red_hash TEXT,
  needs_human_reason TEXT,
  parent_task_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX tasks_project ON tasks (project_id);
CREATE INDEX tasks_kind ON tasks (kind);
CREATE INDEX tasks_stage ON tasks (stage);
CREATE INDEX tasks_status ON tasks (status);
CREATE INDEX tasks_parent ON tasks (parent_task_id);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  project_id TEXT,
  task_id TEXT,
  type TEXT NOT NULL,
  actor TEXT NOT NULL,
  data_json TEXT NOT NULL
);
CREATE INDEX events_task ON events (task_id, id);
CREATE INDEX events_project ON events (project_id, id);
CREATE INDEX events_type ON events (type, id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  role TEXT NOT NULL,
  agent_label TEXT,
  harness TEXT,
  cwd TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT
);
CREATE INDEX sessions_task ON sessions (task_id);

CREATE TABLE handovers (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  session_id TEXT,
  by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  body_json TEXT NOT NULL,
  git_json TEXT,
  consumed_at TEXT
);
CREATE INDEX handovers_task ON handovers (task_id);

CREATE TABLE gate_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  change_key TEXT,
  head TEXT,
  config_sha TEXT,
  green INTEGER,
  checks_json TEXT NOT NULL,
  report TEXT
);
CREATE INDEX gate_runs_task ON gate_runs (task_id);

CREATE TABLE proofs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  criterion_id TEXT,
  kind TEXT NOT NULL,
  claim TEXT,
  command TEXT,
  expect_exit INTEGER,
  expect_output TEXT,
  exit_code INTEGER,
  passed INTEGER NOT NULL,
  transcript_path TEXT,
  artifact_path TEXT,
  mime TEXT,
  caption TEXT,
  change_key TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX proofs_task ON proofs (task_id);

CREATE TABLE reviews (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  round INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  verdict TEXT NOT NULL,
  change_key TEXT,
  findings_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX reviews_task ON reviews (task_id, round);

CREATE TABLE feedback (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  source TEXT NOT NULL,
  body TEXT NOT NULL,
  file TEXT,
  line INTEGER,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX feedback_task ON feedback (task_id);

CREATE TABLE decisions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  question TEXT,
  answer TEXT NOT NULL,
  ref TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX decisions_task ON decisions (task_id);

CREATE TABLE corrections (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  project_id TEXT,
  task_id TEXT,
  class TEXT NOT NULL,
  source TEXT NOT NULL,
  note TEXT NOT NULL,
  rule TEXT
);
CREATE INDEX corrections_class ON corrections (class);

CREATE TABLE errors (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  project_id TEXT,
  task_id TEXT,
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  detail TEXT,
  resolved_at TEXT
);

CREATE TABLE plugins (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  project_id TEXT,
  path TEXT NOT NULL,
  version TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  approved INTEGER NOT NULL,
  state TEXT NOT NULL,
  error TEXT,
  loaded_at TEXT
);

CREATE TABLE plugin_kv (
  plugin_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  PRIMARY KEY (plugin_id, key)
);
