// Page behavior: the process board, the copy button of the install command, the docs page's
// contents that follow the reader, and the docs sidebar.
const { document, window, navigator, setTimeout, clearTimeout, IntersectionObserver } = globalThis;
import { startBoard } from "./board.js";

/** The button copies the command and says so for two seconds. Without a clipboard it stays hidden. */
function startCopy(box) {
  const button = box.querySelector("[data-copy]");
  const label = box.querySelector("[data-copy-label]");
  const command = box.querySelector("[data-copy-text]");
  const idle = label.textContent;
  let timer = 0;
  button.hidden = false;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(command.textContent);
    } catch {
      // The browser refused: select the command, so the next copy shortcut takes it.
      window.getSelection().selectAllChildren(command);
      return;
    }
    label.textContent = "Copied";
    clearTimeout(timer);
    timer = setTimeout(() => {
      label.textContent = idle;
    }, 2000);
  });
}

function startToc(toc) {
  const links = new Map(
    [...toc.querySelectorAll("a[href^='#']")].map((a) => [a.getAttribute("href").slice(1), a]),
  );
  const seen = new Set();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) seen.add(entry.target.id);
        else seen.delete(entry.target.id);
      }
      const first = [...links.keys()].find((id) => seen.has(id));
      if (first === undefined) return;
      for (const [id, a] of links) {
        if (id === first) a.setAttribute("aria-current", "location");
        else a.removeAttribute("aria-current");
      }
    },
    { rootMargin: "-10% 0px -60% 0px" },
  );
  for (const id of links.keys()) {
    const section = document.getElementById(id);
    if (section) observer.observe(section);
  }
}

// The docs sidebar is a disclosure on narrow screens and always open beside the text.
const side = document.querySelector("[data-side]");
if (side) {
  const wide = window.matchMedia("(min-width: 801px)");
  const sync = () => {
    side.open = wide.matches;
  };
  wide.addEventListener("change", sync);
  sync();
}

const board = document.querySelector("[data-board]");
if (board) startBoard(board);
if (navigator.clipboard)
  for (const box of document.querySelectorAll("[data-start]")) startCopy(box);
const toc = document.querySelector("[data-toc]");
if (toc) startToc(toc);
