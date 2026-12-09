// Page behavior: the hero's board, the docs page's contents that follow the reader, and the docs
// sidebar.
const { document, window, IntersectionObserver } = globalThis;
import { startBoard } from "./board.js";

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

const hero = document.querySelector("[data-hero]");
if (hero) startBoard(hero);
const toc = document.querySelector("[data-toc]");
if (toc) startToc(toc);
