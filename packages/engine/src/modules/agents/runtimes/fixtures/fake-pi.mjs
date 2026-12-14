// A scripted `pi --mode rpc` for the runtime tests: no model, every run decided by its prompt text.
// argv: <comma-separated flags> <trace file>. Flags: no-session, stubborn, mute (answers nothing),
// ask-first (the first prompt, whatever its text, is "command-dialog").
import { appendFileSync } from "node:fs";

const [mode = "", trace] = process.argv.slice(2);
const flags = new Set(mode.split(",").filter(Boolean));
const log = (entry) => appendFileSync(trace, `${JSON.stringify(entry)}\n`);
const { FCTRY_ACTOR, FCTRY_HOME, FCTRY_TASK } = process.env;
log({ pid: process.pid, env: { FCTRY_ACTOR, FCTRY_HOME, FCTRY_TASK } });

const write = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const respond = (command, id, data) =>
  write({ id, type: "response", command, success: true, data });
const fail = (command, id, error) =>
  write({ id, type: "response", command, success: false, error });
const text = (delta) =>
  write({
    type: "message_update",
    usage: {},
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta },
  });

let sessionFile = flags.has("no-session") ? undefined : "/sessions/pi-1.jsonl";
let askFirst = flags.has("ask-first");
let running = false;
let queue = { steering: [], followUp: [] };
const dialogs = new Map();

const start = () => {
  running = true;
  write({ type: "agent_start" });
  write({ type: "turn_start" });
};
const settle = (aborted = false) => {
  write({
    type: "message_end",
    message: { role: "assistant", content: [], stopReason: aborted ? "aborted" : "stop" },
  });
  write({ type: "agent_end", messages: [], willRetry: false });
  running = false;
  write({ type: "agent_settled", aborted });
};

function prompt(id, message) {
  // A handover turn stays open while the agent saves its handover with task_pause.
  if (message.includes("skill://core/pause/")) message = "wait";
  switch (message) {
    case "reject":
      fail("prompt", id, "No model configured");
      return;
    case "handled":
      respond("prompt", id, { disposition: "handled" });
      return;
    case "handled-dialog":
      // An extension command that asks a question and returns before it is answered.
      write({
        type: "extension_ui_request",
        id: "d5",
        method: "confirm",
        title: "Reload extensions?",
      });
      dialogs.set("d5", () => undefined);
      respond("prompt", id, { disposition: "handled" });
      return;
    case "command-dialog":
      // An extension command that waits for its question's answer before Pi answers the prompt.
      write({
        type: "extension_ui_request",
        id: "d6",
        method: "confirm",
        title: "Trust this project?",
      });
      dialogs.set("d6", (answer) => {
        text(`trusted ${JSON.stringify(answer.confirmed ?? null)}\n`);
        respond("prompt", id, { disposition: "handled" });
      });
      return;
    case "handled-run":
      // An extension command that starts a run of its own before it returns.
      start();
      respond("prompt", id, { disposition: "handled" });
      setTimeout(() => {
        text("from the command\n");
        settle();
      }, 50);
      return;
    case "handled-settled":
      start();
      text("command run\n");
      settle();
      respond("prompt", id, { disposition: "handled" });
      return;
    case "fast":
      // A run that settles before its prompt is answered.
      start();
      text("quick\n");
      settle();
      respond("prompt", id, { disposition: "started" });
      return;
    case "crash":
      respond("prompt", id, { disposition: "started" });
      start();
      process.stderr.write("pi crashed: out of memory\n");
      process.exit(5);
      return;
  }
  respond("prompt", id, { disposition: "started" });
  start();
  switch (message) {
    case "hello":
      write({ type: "message_start", message: { role: "user", content: "hello" } });
      write({
        type: "message_update",
        usage: {},
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "secret" },
      });
      text("Hi\u2028there\n");
      text("second line");
      write({
        type: "message_end",
        message: { role: "assistant", content: [], stopReason: "toolUse" },
      });
      write({
        type: "tool_execution_start",
        toolCallId: "c1",
        toolName: "bash",
        args: { command: "ls   -la" },
      });
      write({
        type: "tool_execution_end",
        toolCallId: "c1",
        toolName: "bash",
        result: {},
        isError: true,
      });
      write({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 10,
        errorMessage: "529 overloaded",
      });
      settle();
      return;
    case "error":
      write({
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "401 Unauthorized",
        },
      });
      write({ type: "agent_end", messages: [], willRetry: false });
      running = false;
      write({ type: "agent_settled", aborted: false });
      return;
    case "garbage":
      process.stdout.write("{oops\n");
      text("still here\n");
      settle();
      return;
    case "dialog":
      write({
        type: "extension_ui_request",
        id: "d1",
        method: "select",
        title: "Allow dangerous command?",
        options: ["Allow", "Block"],
      });
      dialogs.set("d1", (answer) => {
        text(`answer ${JSON.stringify(answer)}\n`);
        settle();
      });
      return;
    case "confirm":
      write({
        type: "extension_ui_request",
        id: "d2",
        method: "confirm",
        title: "Clear session?",
        message: "All messages will be lost.",
      });
      dialogs.set("d2", (answer) => {
        text(`answer ${JSON.stringify(answer)}\n`);
        settle();
      });
      return;
    case "input":
      write({ type: "extension_ui_request", id: "d3", method: "input", title: "Your name" });
      write({
        type: "extension_ui_request",
        id: "n1",
        method: "notify",
        message: "Heads up",
        notifyType: "warning",
      });
      write({
        type: "extension_ui_request",
        id: "w1",
        method: "setWidget",
        widgetKey: "x",
        widgetLines: ["ignored"],
      });
      dialogs.set("d3", (answer) => {
        text(`answer ${JSON.stringify(answer)}\n`);
        settle();
      });
      return;
    case "timeout":
      write({
        type: "extension_ui_request",
        id: "d4",
        method: "select",
        title: "Quick?",
        options: ["A"],
        timeout: 150,
      });
      setTimeout(() => {
        text("timed out\n");
        settle();
      }, 150);
      return;
    case "blank-dialog": {
      // Dialog ids fctry cannot show a person: whitespace, then empty.
      write({
        type: "extension_ui_request",
        id: "  ",
        method: "select",
        title: "Pick",
        options: ["A"],
      });
      write({ type: "extension_ui_request", id: "", method: "confirm", title: "Sure?" });
      const answered = new Set();
      for (const blank of ["  ", ""]) {
        dialogs.set(blank, (answer) => {
          answered.add(blank);
          text(`answer ${JSON.stringify(answer)}\n`);
          if (answered.size === 2) settle();
        });
      }
      return;
    }
    case "wait":
      return;
    default:
      text(`echo: ${message}\n`);
      settle();
  }
}

function handle(command) {
  const { id, type } = command;
  switch (type) {
    case "get_state":
      respond(type, id, {
        isStreaming: running,
        sessionFile,
        sessionId: "pi-1",
        ...(flags.has("model") && { model: { id: "gpt-5.5" }, thinkingLevel: "medium" }),
        messageCount: 0,
        pendingMessageCount: 0,
      });
      return;
    case "switch_session":
      if (command.sessionPath === "missing") fail(type, id, "Session not found");
      else if (command.sessionPath === "veto") respond(type, id, { cancelled: true });
      else {
        sessionFile = command.sessionPath;
        respond(type, id, { cancelled: false });
      }
      return;
    case "prompt":
      if (running) {
        if (command.streamingBehavior === undefined) {
          fail(type, id, "Agent is already processing. Specify streamingBehavior");
          return;
        }
        queue[command.streamingBehavior === "steer" ? "steering" : "followUp"].push(
          command.message,
        );
        respond(type, id, { disposition: "queued" });
        return;
      }
      prompt(id, askFirst ? "command-dialog" : command.message);
      askFirst = false;
      return;
    case "steer":
    case "follow_up":
      queue[type === "steer" ? "steering" : "followUp"].push(command.message);
      respond(type, id, { disposition: "queued" });
      return;
    case "clear_queue":
      respond(type, id, queue);
      queue = { steering: [], followUp: [] };
      return;
    case "abort":
      if (running) settle(true);
      respond(type, id);
      return;
    case "extension_ui_response": {
      const next = dialogs.get(id);
      dialogs.delete(id);
      next?.(command);
      return;
    }
    default:
      fail(type, id, `Unknown command: ${type}`);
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
    const command = JSON.parse(line);
    log({ in: command });
    if (!flags.has("mute")) handle(command);
    index = buffer.indexOf("\n");
  }
});

if (flags.has("stubborn")) {
  process.on("SIGTERM", () => log({ signal: "SIGTERM" }));
  setInterval(() => undefined, 1000);
} else {
  process.stdin.on("end", () => process.exit(0));
}
