-- Open questions: a decision may wait for its answer (`answer` NULL) with the asking agent's
-- recommended answer. SQLite cannot drop a NOT NULL constraint, so the table is rebuilt.
CREATE TABLE decisions_new (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  question TEXT,
  answer TEXT,
  recommended TEXT,
  ref TEXT,
  created_at TEXT NOT NULL,
  answered_at TEXT
);
INSERT INTO decisions_new (id, task_id, kind, question, answer, recommended, ref, created_at, answered_at)
  SELECT id, task_id, kind, question, answer, NULL, ref, created_at, created_at FROM decisions;
DROP TABLE decisions;
ALTER TABLE decisions_new RENAME TO decisions;
CREATE INDEX decisions_task ON decisions (task_id);
