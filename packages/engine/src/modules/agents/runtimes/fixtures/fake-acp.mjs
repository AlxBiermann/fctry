// A scripted ACP v1 agent for the runtime tests: no model, every turn decided by its prompt text.
// argv: <comma-separated flags> <trace file>. Flags: load, resume, stubborn, hang-init, v2, auth, crlf.
import { appendFileSync } from "node:fs";

const [mode = "", trace] = process.argv.slice(2);
const flags = new Set(mode.split(",").filter(Boolean));
const log = (entry) => appendFileSync(trace, `${JSON.stringify(entry)}\n`);
const { FCTRY_ACTOR, FCTRY_HOME, FCTRY_TASK } = process.env;
log({ pid: process.pid, env: { FCTRY_ACTOR, FCTRY_HOME, FCTRY_TASK } });

const eol = flags.has("crlf") ? "\r\n" : "\n";
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}${eol}`);
const update = (sessionId, body) =>
  send({ method: "session/update", params: { sessionId, update: body } });
const chunk = (sessionId, text) =>
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

let sessionId = null;
/** The id of the prompt request still waiting for its stop reason. */
let turn = null;
let cancelled = false;
const awaiting = new Map();

const end = (stopReason) => {
  if (turn === null) return;
  send({ id: turn, result: { stopReason } });
  turn = null;
};

function prompt(id, text) {
  turn = id;
  cancelled = false;
  switch (text) {
    case "hello":
      update(sessionId, {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "secret thought" },
      });
      chunk(sessionId, "Hel");
      chunk(sessionId, "lo\nwor");
      chunk(sessionId, "ld");
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Read README.md",
        kind: "read",
        status: "pending",
      });
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" });
      chunk(sessionId, "done");
      update("someone-else", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "not mine" },
      });
      end("end_turn");
      return;
    case "change-model":
      for (const target of [sessionId, "someone-else"]) {
        update(target, {
          sessionUpdate: "config_option_update",
          configOptions: [
            { id: "model", currentValue: target === sessionId ? "opus" : "not mine" },
            { id: "reasoning", category: "thought_level", currentValue: "high" },
            { id: "unrelated", currentValue: "unrelated-option-value" },
          ],
        });
      }
      end("end_turn");
      return;
    case "wait":
      return;
    case "permission":
      send({
        id: "p1",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "t2", title: "Run rm -rf build" },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      });
      awaiting.set("p1", (message) => {
        chunk(sessionId, `outcome ${JSON.stringify(message.result.outcome)}\n`);
        if (message.result.outcome.outcome === "selected") end("end_turn");
        else if (cancelled) end("cancelled");
      });
      return;
    case "bad-permission":
      send({
        id: 7,
        method: "session/request_permission",
        params: { sessionId, toolCall: { toolCallId: "t3", title: "No options" }, options: [] },
      });
      awaiting.set(7, (message) => {
        chunk(sessionId, `outcome ${JSON.stringify(message.result.outcome)}\n`);
        end("end_turn");
      });
      return;
    case "blank-option": {
      // Option ids fctry cannot answer exactly: whitespace, then one offered twice.
      const ask = (requestId, optionIds) =>
        send({
          id: requestId,
          method: "session/request_permission",
          params: {
            sessionId,
            toolCall: { toolCallId: "t4", title: "Edit file" },
            options: optionIds.map((optionId) => ({
              optionId,
              name: "Option",
              kind: "allow_once",
            })),
          },
        });
      ask(8, [" \t", "allow"]);
      awaiting.set(8, () => {
        ask(9, ["allow", "allow"]);
        awaiting.set(9, (message) => {
          chunk(sessionId, `outcome ${JSON.stringify(message.result.outcome)}\n`);
          end("end_turn");
        });
      });
      return;
    }
    case "deaf":
      // Asks for so much that the answers fill the pipe, then stops reading its stdin.
      for (let i = 0; i < 100; i++) send({ id: `x${String(i)}`, method: "x".repeat(10_000) });
      chunk(sessionId, "flooded\n");
      process.stdin.pause();
      // Pausing the only input handle would otherwise let Node exit before the client stops it.
      setInterval(() => undefined, 1000);
      return;
    case "fs":
      send({ id: 99, method: "fs/read_text_file", params: { sessionId, path: "/etc/hosts" } });
      awaiting.set(99, (message) => {
        chunk(sessionId, `fs error ${String(message.error?.code)}\n`);
        end("end_turn");
      });
      return;
    case "garbage":
      process.stdout.write("this is not json{\n");
      chunk(sessionId, "after garbage\n");
      end("end_turn");
      return;
    case "crash":
      process.stderr.write("boom: model unavailable\n");
      process.exit(3);
      return;
    case "fail":
      send({ id, error: { code: -32603, message: "Internal error: quota exceeded" } });
      turn = null;
      return;
    case "refuse":
      end("refusal");
      return;
    case "ack-only":
      send({ id, result: {} });
      return;
    case "late":
      end("end_turn");
      chunk(sessionId, "not part of a live turn\n");
      send({
        id: "late",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "late", title: "Late request" },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
        },
      });
      return;
    default:
      chunk(sessionId, `echo: ${text}\n`);
      end("end_turn");
  }
}

function handle(message) {
  if (message.method === undefined) {
    const next = awaiting.get(message.id);
    awaiting.delete(message.id);
    next?.(message);
    return;
  }
  const { id, method, params } = message;
  switch (method) {
    case "initialize":
      if (flags.has("hang-init")) return;
      send({
        id,
        result: {
          protocolVersion: flags.has("v2") ? 2 : 1,
          agentCapabilities: {
            loadSession: flags.has("load"),
            sessionCapabilities: flags.has("resume") ? { resume: {} } : {},
          },
          authMethods: [],
        },
      });
      return;
    case "session/new":
      if (flags.has("auth")) {
        send({ id, error: { code: -32000, message: "Authentication required" } });
        return;
      }
      sessionId = "sess-new";
      if (flags.has("immediate-config")) {
        const batch = [
          { id, result: { sessionId, models: { currentModelId: "initial" } } },
          ...[sessionId, "someone-else"].map((target) => ({
            method: "session/update",
            params: {
              sessionId: target,
              update: {
                sessionUpdate: "config_option_update",
                configOptions: [
                  { id: "model", currentValue: target === sessionId ? "selected" : "unrelated" },
                ],
              },
            },
          })),
        ];
        process.stdout.write(
          batch.map((frame) => JSON.stringify({ jsonrpc: "2.0", ...frame }) + eol).join(""),
        );
        return;
      }
      send({ id, result: { sessionId, models: { currentModelId: "sonnet" } } });
      return;
    case "session/load":
    case "session/resume":
      if (params.sessionId === "missing") {
        send({ id, error: { code: -32002, message: "Resource not found" } });
        return;
      }
      sessionId = params.sessionId;
      if (method === "session/load") {
        update(sessionId, {
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "old prompt" },
        });
        chunk(sessionId, "old history\n");
      }
      send({ id, result: method === "session/load" ? null : {} });
      return;
    case "session/prompt":
      if (turn !== null) {
        send({ id, error: { code: -32603, message: "busy" } });
        return;
      }
      prompt(id, params.prompt[0].text);
      return;
    case "session/cancel":
      cancelled = true;
      if (!awaiting.has("p1")) end("cancelled");
      return;
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: "Method not found" } });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (data) => {
  buffer += data;
  let index = buffer.indexOf("\n");
  while (index !== -1) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    const message = JSON.parse(line);
    log({ in: message });
    handle(message);
    index = buffer.indexOf("\n");
  }
});

if (flags.has("stubborn")) {
  process.on("SIGTERM", () => log({ signal: "SIGTERM" }));
  setInterval(() => undefined, 1000);
} else {
  process.stdin.on("end", () => process.exit(0));
}
