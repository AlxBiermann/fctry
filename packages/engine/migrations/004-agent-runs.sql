CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  role TEXT NOT NULL,
  runtime TEXT NOT NULL,
  harness TEXT NOT NULL,
  cwd TEXT NOT NULL,
  identity TEXT NOT NULL,
  factory_session_id TEXT,
  external_session_id TEXT,
  state TEXT NOT NULL,
  started_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ended_at TEXT,
  error TEXT,
  permissions_json TEXT NOT NULL,
  capabilities_json TEXT NOT NULL
);

CREATE UNIQUE INDEX agent_live_role ON agent_runs(task_id, role) WHERE ended_at IS NULL;
CREATE INDEX agent_history ON agent_runs(task_id, started_at);
CREATE INDEX agent_session ON agent_runs(factory_session_id) WHERE factory_session_id IS NOT NULL;

CREATE TABLE agent_logs (
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX agent_log_tail ON agent_logs(run_id);
