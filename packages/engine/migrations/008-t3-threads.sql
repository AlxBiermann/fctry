-- A remote thread outlives the daemon. Reattach to the same turn after restart.
ALTER TABLE agent_runs ADD COLUMN t3_json TEXT;
