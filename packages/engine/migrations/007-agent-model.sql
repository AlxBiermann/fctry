-- Keep launch settings separate from what the running provider actually reports.
ALTER TABLE agent_runs ADD COLUMN launch_json TEXT;
ALTER TABLE agent_runs ADD COLUMN model TEXT;
ALTER TABLE agent_runs ADD COLUMN effort TEXT;
