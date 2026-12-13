// An exercise, not a client of the daemon. Each task keeps its own activity and unsent message
// until Reset demo or a reload. No commands, network requests or browser storage.
const { document } = globalThis;
const desk = document.querySelector("#agents");
const tasks = [...desk.querySelectorAll("[data-run]")];
const reset = desk.querySelector("[data-reset]");
const panel = desk.querySelector("#run-panel");
const title = panel.querySelector("h3");
const controls = panel.querySelector("[data-controls]");
const tape = panel.querySelector("ol");
const instruction = panel.querySelector("#demo-instruction");
const detail = panel.querySelector("[data-detail]");
const input = panel.querySelector("input");
const options = panel.querySelector("[data-options]");
const announcement = desk.querySelector("[data-announcement]");

const states = {
  approval: "Needs you",
  working: "Working",
  idle: "Idle",
  paused: "Paused",
  stopped: "Stopped",
};

function examples() {
  return {
    acp: {
      role: "Worker on ACP",
      stage: "Building",
      state: "approval",
      log: [
        ["prompt", "Retry a timeout once. Never repeat a write."],
        ["message", "Added a regression test for duplicate requests."],
        ["tool", "git diff --stat: 4 files changed, +86 -9"],
      ],
      handover: "Retry logic and tests are in place. Next, verify that writes only run once.",
    },
    pi: {
      role: "Worker on Pi",
      stage: "Building",
      state: "working",
      draft: "10 seconds total, not per try.",
      log: [
        ["prompt", "Bound the time spent retrying."],
        ["tool", "Read src/retry.ts"],
        ["message", "I’ll add a timeout to each attempt."],
      ],
      handover: "Found the retry loop in src/retry.ts. Next, test it with a fake clock.",
    },
    herdr: {
      role: "Reviewer on herdr",
      stage: "Reviewing",
      state: "paused",
      log: [
        ["task", "Review abort handling on B-11."],
        ["stage", "Gate passed. Review round 2 of 3."],
        ["status", "The reviewer saved a handover and paused."],
      ],
      handover: "The abort signal reaches the request. Next, check cancellation during backoff.",
    },
  };
}

let runs = examples();
let selected = tasks[0];
let view = "run";

function button(parent, label, action, primary = false) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = primary ? "primary" : "link";
  el.textContent = label;
  el.addEventListener("click", action);
  parent.append(el);
  return el;
}

function describe(hint, text) {
  instruction.textContent = hint;
  detail.textContent = text;
}

function show() {
  const kind = selected.dataset.run;
  const run = runs[kind];
  const { state, stage, role } = run;
  for (const task of tasks) {
    task.setAttribute("aria-pressed", String(task === selected));
    task.dataset.state = runs[task.dataset.run].state;
    task.querySelector(".desk__state").textContent = states[task.dataset.state];
  }
  panel.dataset.state = view === "run" ? state : view;
  title.querySelector("[data-task]").textContent =
    selected.querySelector(".desk__task").textContent;
  title.querySelector("[data-role]").textContent = role;
  title.querySelector("[data-stage]").textContent = stage;
  tape.replaceChildren();
  // herdr does not forward the agent's output to the activity log.
  const lines =
    view === "terminal"
      ? [
          ["codex", "Review Abort signal support on B-11."],
          ["read", "src/backoff.ts"],
          ["review", "A request can still start if you cancel during backoff."],
        ]
      : run.log;
  for (const [label, text] of lines) {
    const line = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = label;
    line.append(name, text);
    tape.append(line);
  }
  controls.replaceChildren();
  options.replaceChildren();
  input.hidden = true;
  detail.hidden = false;

  function step(next, result, entry) {
    if (entry) run.log.push(entry);
    run.log.push(["status", result]);
    run.log.splice(0, run.log.length - 3);
    run.state = next;
    view = "run";
    show();
    // The control that triggered the change no longer exists.
    if (input.hidden) title.focus({ preventScroll: true });
    else input.focus({ preventScroll: true });
    announcement.textContent = `${result} ${states[next]}.`;
  }

  if (view === "terminal") {
    describe("Terminal preview", "In herdr, you work directly in the reviewer’s terminal.");
    button(options, "Back to Agents", closeView, true).focus();
    return;
  }
  if (view === "confirm") {
    describe("Stop this agent?", `The task stays in ${stage}. No handover will be saved.`);
    button(options, "Cancel", closeView, true).focus();
    button(options, "Stop agent", () => step("stopped", "Agent stopped without a handover."));
    return;
  }

  if (state === "paused" || state === "stopped") {
    const paused = state === "paused";
    if (paused) describe("Saved handover", run.handover);
    else describe("Run stopped", `Start a new run to continue the task in ${stage}.`);
    button(
      options,
      paused ? "Resume agent" : "Start agent",
      () => {
        step(
          kind === "acp" ? "approval" : "working",
          paused ? "Resumed from the handover." : "New run started.",
        );
      },
      true,
    );
    return;
  }

  if (state !== "idle") {
    button(controls, "Interrupt turn", () =>
      step("idle", "Turn interrupted. The agent is still running."),
    );
  }
  button(controls, "Pause with handover", () => {
    step("paused", "Handover saved. Task paused.", ["prompt", "Leave a handover before pausing."]);
  });
  button(controls, "Stop agent", () => {
    view = "confirm";
    show();
  });

  if (state === "approval") {
    describe("Allow the worker to run this command?", "pnpm test retry");
    button(
      options,
      "Allow once",
      () =>
        step("idle", "3 tests passed. No further commands approved.", ["tool", "pnpm test retry"]),
      true,
    );
    button(options, "Reject", () => step("idle", "Permission denied. The tests did not run."));
  } else if (kind === "pi") {
    const idle = state === "idle";
    instruction.textContent = idle
      ? "Start a new turn with Pi."
      : "Steer the next step or queue a message for after this turn.";
    input.hidden = false;
    detail.hidden = true;
    input.value = run.draft;
    function send(result) {
      const message = run.draft.trim();
      run.draft = "";
      step("working", result, ["prompt", message]);
    }
    button(
      options,
      idle ? "Send prompt" : "Steer",
      () => send(idle ? "New turn started." : "Steering sent before Pi’s next step."),
      true,
    );
    if (!idle)
      button(options, "Queue follow-up", () => send("Follow-up queued for the end of this turn."));
    updateMessage();
  } else if (state === "idle") {
    const prompt =
      kind === "acp" ? "Run the retry tests again." : "Check cancellation during backoff.";
    describe("The agent is idle. Send a new prompt:", prompt);
    button(
      options,
      "Send prompt",
      () => step(kind === "acp" ? "approval" : "working", "New turn started.", ["prompt", prompt]),
      true,
    );
  } else {
    describe("herdr terminal", "Read the review and answer requests in the terminal.");
    button(
      options,
      "Show terminal",
      () => {
        view = "terminal";
        show();
      },
      true,
    );
  }
}

function closeView() {
  const terminal = view === "terminal";
  view = "run";
  show();
  const opener = terminal ? options.firstElementChild : controls.lastElementChild;
  opener.focus();
}

function updateMessage() {
  runs.pi.draft = input.value;
  for (const option of options.children) option.disabled = !input.value.trim();
}

input.addEventListener("input", updateMessage);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) options.firstElementChild.click();
});
panel.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && view !== "run") closeView();
});
function select(task) {
  selected = task;
  view = "run";
  show();
  announcement.textContent = `${runs[task.dataset.run].role}. ${instruction.textContent}`;
}
for (const task of tasks) task.addEventListener("click", () => select(task));
reset.addEventListener("click", () => {
  runs = examples();
  select(tasks[0]);
  announcement.textContent = "Demo reset. B-14 is waiting for approval.";
});
show();
desk.querySelector("[data-demo]").hidden = false;
reset.hidden = false;
