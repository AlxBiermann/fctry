// The process demo: task B-14 moves through the stages of the Build process, fails its first
// gate on `lint`, goes back to Building, passes the second gate and ends in Merged. The state is a
// pure function of the loop time; rendering writes to the page only when the frame changes.
const {
  document,
  window,
  performance,
  requestAnimationFrame,
  cancelAnimationFrame,
  IntersectionObserver,
} = globalThis;

export const LOOP_MS = 22000;
export const PAYOFF_MS = 15000;

const STAGES = ["ready", "building", "validating", "reviewing", "pr", "merged"];
const CHECKS = ["lint", "test", "e2e", "proofs"];
const STEP_MS = 600;
// The card is on its way into Validating while the first check runs, so that check gets longer.
const LEAD_MS = 700;

// Travel between two places, and arrival from nowhere.
const TRAVEL = "cubic-bezier(0.45, 0, 0.1, 1)";
const ARRIVE = "cubic-bezier(0.25, 0.8, 0.25, 1)";
const TRAVEL_MS = 720;
const ARRIVE_MS = 600;
const LEAVE_MS = 300;

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

const waiting = () => CHECKS.map(() => "wait");

/** One gate run from `start`: the first check runs LEAD_MS + STEP_MS, the next ones STEP_MS. */
function gateRun(start, outcomes) {
  const keys = [];
  const lamps = waiting();
  CHECKS.forEach((id, i) => {
    if (i > 0) lamps[i - 1] = outcomes[i - 1];
    lamps[i] = "run";
    keys.push([
      i === 0 ? start : start + LEAD_MS + i * STEP_MS,
      {
        stage: "validating",
        lamps: [...lamps],
        running: id,
        verdict: { text: "Gate running: ", code: id },
      },
    ]);
  });
  return keys;
}

// Each key lists what changes; a frame carries everything else over from the key before it.
const KEYS = [
  [
    0,
    {
      stage: "ready",
      age: "1 min",
      lamps: waiting(),
      green: false,
      proofs: "2 of 3 proofs",
      running: null,
      verdict: { text: "Ready: waiting for a worker" },
    },
  ],
  [2000, { stage: "building", verdict: { text: "Building: worker on ACP" } }],
  ...gateRun(4400, ["fail", "ok", "ok"]),
  [
    8200,
    {
      stage: "building",
      age: "3 min",
      running: null,
      verdict: { v: "red", text: "gate: RED (lint)", machine: true },
    },
  ],
  ...gateRun(10800, ["ok", "ok", "ok"]),
  [
    14600,
    {
      lamps: CHECKS.map(() => "ok"),
      green: true,
      proofs: "3 of 3 proofs",
      running: null,
      verdict: { v: "green", text: "gate: GREEN", machine: true },
    },
  ],
  [16200, { stage: "reviewing", verdict: { text: "Reviewing: reviewer on herdr" } }],
  [18000, { stage: "pr", verdict: { text: "PR: Waiting for the pull request to merge." } }],
  [19600, { stage: "merged", verdict: { v: "green", text: "Merged 1 min ago" } }],
];

const FRAMES = [];
for (const [, change] of KEYS) FRAMES.push({ ...FRAMES.at(-1), ...change });

/** The index of the frame shown at loop time `t`. */
function frameAt(t) {
  let index = 0;
  while (index + 1 < KEYS.length && KEYS[index + 1][0] <= t) index += 1;
  return index;
}

function span(text, className) {
  const el = document.createElement("span");
  if (className) el.className = className;
  el.textContent = text;
  return el;
}

/** Puts `next` into a `.roll` slot: what stood there leaves upwards, `next` comes up after it. */
function roll(slot, next, moving) {
  const old = [...slot.children];
  slot.append(next);
  const last = moving ? old.pop() : undefined;
  for (const el of old) el.remove();
  if (!last) return;
  last
    .animate(
      { translate: ["0 0", "0 -0.6em"], opacity: [1, 0] },
      { duration: 160, easing: "ease-in", fill: "forwards" },
    )
    .finished.then(() => last.remove());
  next.animate(
    { translate: ["0 0.6em", "0 0"], opacity: [0, 1] },
    { duration: 280, delay: 100, easing: ARRIVE, fill: "backwards" },
  );
}

function createBoard(hero) {
  const card = hero.querySelector(".card[data-focus]");
  const cols = new Map([...hero.querySelectorAll("[data-col]")].map((c) => [c.dataset.col, c]));
  const lists = new Map([...cols].map(([id, col]) => [id, col.querySelector("ul")]));
  const counts = new Map(
    [...cols].map(([id, col]) => [id, { slot: col.querySelector("[data-count]"), n: -1 }]),
  );
  const nodes = [...hero.querySelectorAll(".stageline li")];
  const lamps = [...card.querySelectorAll("[data-strip] li")];
  const ages = [...card.querySelectorAll("[data-age]")];
  const failed = card.querySelector("[data-failed]");
  const failedId = card.querySelector("[data-failed-id]");
  const proofs = card.querySelector("[data-proofs]");
  const running = card.querySelector("[data-running]");
  const runningId = card.querySelector("[data-running-id]");
  const bar = hero.querySelector("[data-verdict]");
  const word = bar.querySelector("[data-word]");
  const stacked = window.matchMedia("(max-width: 999px)");
  // The markup stands at the payoff frame.
  let shown = frameAt(PAYOFF_MS);
  let fresh = true;
  // The verdict line's words and, while it names a running check, the slot of that name.
  let spoken = "";
  let codeSlot = null;
  // Counts the card's moves, so a move that waits for an exit knows when another one overtook it.
  let moves = 0;

  for (const [id, count] of counts) count.n = lists.get(id).children.length;

  function count(moving) {
    for (const [id, entry] of counts) {
      const n = lists.get(id).children.length;
      if (n === entry.n) continue;
      entry.n = n;
      roll(entry.slot, span(String(n)), moving);
    }
  }

  /** Puts the card at the head of the stage's column and lights that column. */
  function place(stage) {
    lists.get(stage).prepend(card);
    card.dataset.stage = stage;
    const at = STAGES.indexOf(stage);
    for (const [id, col] of cols) col.toggleAttribute("data-current", id === stage);
    nodes.forEach((node, i) => {
      node.dataset.p = i < at ? "passed" : i === at ? "current" : "later";
    });
  }

  /** Slides every item of `items` from the place it had in `before` to the one it has now. */
  function settle(items, before, timing, lift = 0) {
    items.forEach((el, i) => {
      const now = el.getBoundingClientRect();
      const dx = before[i].left - now.left;
      const dy = before[i].top - now.top - lift;
      if (dx !== 0 || dy !== 0) el.animate({ translate: [`${dx}px ${dy}px`, "0 0"] }, timing);
    });
  }

  /** The card travels to the stage's column; the cards of both columns make room as it goes. */
  function travel(stage) {
    const to = lists.get(stage);
    const rest = [...card.parentElement.children, ...to.children].filter((el) => el !== card);
    const before = rest.map((el) => el.getBoundingClientRect());
    const from = card.getBoundingClientRect();
    place(stage);
    const at = card.getBoundingClientRect();
    const timing = { duration: TRAVEL_MS, easing: TRAVEL };
    const frames = { translate: [`${from.left - at.left}px ${from.top - at.top}px`, "0 0"] };
    // Into Merged the card becomes a row: its box changes with the trip, and the rows under it,
    // which the changing height pushes, start that much higher.
    const grow = from.height - at.height;
    if (Math.abs(grow) > 1) {
      frames.width = [`${from.width}px`, `${at.width}px`];
      frames.height = [`${from.height}px`, `${at.height}px`];
    }
    card.animate(frames, timing);
    rest.forEach((el, i) => {
      settle([el], [before[i]], timing, el.parentElement === to && Math.abs(grow) > 1 ? grow : 0);
    });
    count(true);
  }

  /** The loop starts over: the merged row closes, then the task arrives in Ready from above. */
  function restart(stage) {
    const move = moves;
    const leave = card.animate(
      { height: [`${card.offsetHeight}px`, "0px"], opacity: [1, 0] },
      { duration: LEAVE_MS, easing: "ease-in", fill: "forwards" },
    );
    leave.finished.then(() => {
      leave.cancel();
      if (move !== moves) return;
      const rest = [...lists.get(stage).children];
      const before = rest.map((el) => el.getBoundingClientRect());
      place(stage);
      const timing = { duration: ARRIVE_MS, easing: ARRIVE };
      settle(rest, before, timing);
      card.animate({ translate: ["0 -1rem", "0 0"], opacity: [0, 1] }, timing);
      count(true);
    });
  }

  function say(verdict, moving) {
    const { v, text, code, machine } = verdict;
    if (v) bar.dataset.v = v;
    else delete bar.dataset.v;
    if (code && codeSlot && spoken === text) {
      codeSlot.style.width = `${code.length}ch`;
      roll(codeSlot, span(code), moving);
      return;
    }
    const line = span(text, machine ? "mono" : "");
    spoken = text;
    codeSlot = null;
    if (code) {
      codeSlot = span("", "roll roll--code mono");
      codeSlot.style.width = `${code.length}ch`;
      codeSlot.append(span(code));
      line.append(codeSlot);
    }
    roll(word, line, moving);
  }

  function render(t) {
    const index = frameAt(t);
    if (index === shown) return;
    const frame = FRAMES[index];
    const before = FRAMES[shown];
    // Nothing moves on the first frame or with reduced motion; the card does not travel where the
    // board shows one card at a time.
    const moving = !fresh && !reduced.matches;
    const forward = index > shown;
    shown = index;
    fresh = false;
    if (card.dataset.stage !== frame.stage) {
      moves += 1;
      if (!moving || stacked.matches) {
        for (const animation of card.getAnimations()) animation.cancel();
        place(frame.stage);
        count(moving);
      } else if (forward) travel(frame.stage);
      else restart(frame.stage);
    }
    lamps.forEach((lamp, i) => {
      lamp.dataset.s = frame.lamps[i];
      lamp.toggleAttribute("data-green", frame.green);
    });
    const red = CHECKS.filter((_, i) => frame.lamps[i] === "fail");
    failed.toggleAttribute("data-on", red.length > 0);
    if (red.length > 0) failedId.textContent = red.join(", ");
    for (const age of ages) age.textContent = frame.age;
    proofs.textContent = frame.proofs;
    running.hidden = frame.running === null;
    if (frame.running !== null) runningId.textContent = frame.running;
    if (frame.verdict !== before.verdict) say(frame.verdict, moving);
  }

  return { render };
}

export function startBoard(hero) {
  const board = createBoard(hero);
  const button = hero.querySelector("[data-pause]");
  const buttonLabel = button.querySelector("[data-pause-label]");

  let loopT = 0;
  let last = 0;
  let raf = 0;
  let playing = true;
  let visible = true;

  const running = () => playing && visible && !document.hidden && !reduced.matches;

  function paint() {
    board.render(reduced.matches ? PAYOFF_MS : loopT);
  }

  function frame(now) {
    raf = 0;
    const dt = Math.min(100, now - last);
    last = now;
    loopT = (loopT + dt) % LOOP_MS;
    paint();
    schedule();
  }

  function schedule() {
    if (raf || !running()) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }

  function halt() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  function update() {
    button.hidden = reduced.matches;
    button.setAttribute("aria-pressed", String(!playing));
    buttonLabel.textContent = playing ? "Pause animation" : "Play animation";
    if (running()) schedule();
    else halt();
    paint();
  }

  button.addEventListener("click", () => {
    playing = !playing;
    update();
  });
  reduced.addEventListener("change", update);
  document.addEventListener("visibilitychange", update);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(hero);

  update();
}
