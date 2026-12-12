CREATE INDEX tasks_started ON tasks (started_at, id);
CREATE INDEX tasks_finished ON tasks (status, finished_at, id) WHERE status = 'done';
CREATE INDEX events_type_time ON events (type, ts, task_id);
CREATE INDEX events_task_type ON events (task_id, type, id);
CREATE INDEX gate_runs_finished ON gate_runs (finished_at, task_id);
CREATE INDEX reviews_created ON reviews (created_at, task_id);
