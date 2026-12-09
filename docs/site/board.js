// The hero's build board: task B-14 moves through the stages of the Build process, fails its first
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
export const PAYOFF_MS = 14000;

const STAGES = ["ready", "building", "validating", "reviewing", "pr", "merged"];
const CHECKS = ["lint", "test", "e2e", "proofs"];
const STEP_MS = 600;

const waiting = () => CHECKS.map(() => "wait");

/** One gate run from `start`: each check runs for STEP_MS, the last one until `end`. */
function gateRun(start, outcomes) {
  const keys = [];
  const lamps = waiting();
  CHECKS.forEach((id, i) => {
    if (i > 0) lamps[i - 1] = outcomes[i - 1];
    lamps[i] = "run";
    keys.push([
      start + i * STEP_MS,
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
      verdict: { text: "Ready: Waiting for you in Ready" },
    },
  ],
  [2200, { stage: "building", verdict: { text: "Building: claude is working on Building." } }],
  ...gateRun(5000, ["fail", "ok", "ok"]),
  [
    8600,
    {
      stage: "building",
      age: "3 min",
      running: null,
      verdict: { v: "red", text: "gate: RED (lint)", machine: true },
    },
  ],
  ...gateRun(11600, ["ok", "ok", "ok"]),
  [
    15200,
    {
      lamps: CHECKS.map(() => "ok"),
      green: true,
      proofs: "3 of 3 proofs",
      running: null,
      verdict: { v: "green", text: "gate: GREEN", machine: true },
    },
  ],
  [15800, { stage: "reviewing", verdict: { text: "Review round 1 of 3" } }],
  [18200, { stage: "pr", verdict: { text: "PR: Waiting for the pull request to merge." } }],
  [20200, { stage: "merged", verdict: { v: "green", text: "Merged 1 min ago" } }],
];

const FRAMES = [];
for (const [, change] of KEYS) FRAMES.push({ ...FRAMES.at(-1), ...change });

/** The index of the frame shown at loop time `t`. */
function frameAt(t) {
  let index = 0;
  while (index + 1 < KEYS.length && KEYS[index + 1][0] <= t) index += 1;
  return index;
}

function createBoard(hero) {
  const card = hero.querySelector(".card[data-focus]");
  const cols = new Map([...hero.querySelectorAll("[data-col]")].map((c) => [c.dataset.col, c]));
  const nodes = [...hero.querySelectorAll(".stageline li")];
  const lamps = [...card.querySelectorAll("[data-strip] li")];
  const age = card.querySelector("[data-age]");
  const proofs = card.querySelector("[data-proofs]");
  const running = card.querySelector("[data-running]");
  const runningId = card.querySelector("[data-running-id]");
  const bar = hero.querySelector("[data-verdict]");
  const word = bar.querySelector("[data-word]");
  const stacked = window.matchMedia("(max-width: 999px)");
  // The markup stands at the payoff frame.
  let shown = frameAt(PAYOFF_MS);

  function move(stage, slide) {
    const before = slide ? card.getBoundingClientRect() : null;
    const list = cols.get(stage).querySelector("ul");
    if (stage === "merged") list.prepend(card);
    else list.append(card);
    card.dataset.stage = stage;
    if (before) {
      const after = card.getBoundingClientRect();
      card.style.transition = "none";
      card.style.transform = `translate(${before.left - after.left}px, ${before.top - after.top}px)`;
      card.getBoundingClientRect();
      requestAnimationFrame(() => {
        card.style.transition = "";
        card.style.transform = "";
      });
    }
    const at = STAGES.indexOf(stage);
    for (const [id, col] of cols) {
      col.toggleAttribute("data-current", id === stage);
      col.querySelector("[data-count]").textContent = String(
        col.querySelector("ul").children.length,
      );
    }
    nodes.forEach((node, i) => {
      node.dataset.p = i < at ? "passed" : i === at ? "current" : "later";
    });
  }

  function render(t) {
    const index = frameAt(t);
    if (index === shown) return;
    const frame = FRAMES[index];
    // No slide when the loop starts over, nor where the board shows one card at a time.
    const slide = index > shown && !stacked.matches;
    shown = index;
    if (card.dataset.stage !== frame.stage) move(frame.stage, slide);
    lamps.forEach((lamp, i) => {
      lamp.dataset.s = frame.lamps[i];
      lamp.toggleAttribute("data-green", frame.green);
    });
    age.textContent = frame.age;
    proofs.textContent = frame.proofs;
    running.hidden = frame.running === null;
    if (frame.running !== null) runningId.textContent = frame.running;
    const { v, text, code, machine } = frame.verdict;
    if (v) bar.dataset.v = v;
    else delete bar.dataset.v;
    word.classList.toggle("mono", machine === true);
    word.textContent = text;
    if (code) {
      const id = document.createElement("span");
      id.className = "mono";
      id.textContent = code;
      word.append(id);
    }
  }

  return { render };
}

export function startBoard(hero) {
  const board = createBoard(hero);
  const button = hero.querySelector("[data-pause]");
  const buttonLabel = button.querySelector("[data-pause-label]");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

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
