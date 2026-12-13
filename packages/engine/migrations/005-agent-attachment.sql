-- A failed attempt must not displace a resumable conversation. Version 4 recorded the first
-- attachment only indirectly, through the runtime's session id or its streaming/terminal handle.
ALTER TABLE agent_runs ADD COLUMN attached_at TEXT;
UPDATE agent_runs SET attached_at = started_at
WHERE external_session_id IS NOT NULL
   OR json_extract(capabilities_json, '$.streaming')
   OR json_extract(capabilities_json, '$.terminalAttach');
CREATE INDEX agent_conversation ON agent_runs(task_id, role) WHERE attached_at IS NOT NULL;
