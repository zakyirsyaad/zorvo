// The two parts of the home page that are about the lab itself. Both are plain lists in the HTML;
// here each gets a board of cells. In the first you pick a network, in the second the posts pass by.
import { createBoard, readLogo } from "./board.js";

const STILL = matchMedia("(prefers-reduced-motion: reduce)");
const MOUSE = matchMedia("(hover: hover) and (pointer: fine)");
/** A pointer on its way to somewhere else crosses a name faster than this. */
const DWELL_MS = 90;
/** Where on the screen a post is read, as a share of the window's height from the top. */
const READING_LINE = { beside: 0.5, under: 0.66 };

/** Calls back once a mouse has rested on the element. */
function onRest(element, callback) {
  let timer = 0;
  element.addEventListener("pointerenter", () => {
    if (MOUSE.matches) timer = setTimeout(callback, DWELL_MS);
  });
  element.addEventListener("pointerleave", () => clearTimeout(timer));
}

/** The names become buttons. What runs on the chosen network shows in one place beside them. */
function startNetworks(part) {
  const canvas = part.querySelector(".board");
  const text = part.querySelector("[data-text]");
  const list = part.querySelector(".nets");
  const board = createBoard(canvas, part.querySelector("h2"));
  if (!board) {
    canvas.remove();
    return undefined;
  }

  let chosen = -1;
  let scrolledTo = 0;
  const rows = [...list.querySelectorAll("li")].map((row, index) => {
    const label = row.querySelector("b");
    const runs = row.querySelector(".runs");
    const button = document.createElement("button");
    button.type = "button";
    button.append(...label.childNodes);
    button.setAttribute("aria-controls", (runs.id = `runs-${index}`));
    label.replaceWith(button);
    const svg = button.querySelector("svg");
    return { name: button.textContent, logo: svg ? readLogo(svg) : undefined, button, runs };
  });
  const choose = (index) => {
    if (index === chosen) return;
    chosen = index;
    rows.forEach((row, other) => {
      row.button.setAttribute("aria-expanded", String(other === index));
      row.runs.classList.toggle("is-on", other === index);
    });
    board.show(rows[index].name, "type", 1, rows[index].logo);
  };
  rows.forEach((row, index) => {
    row.button.addEventListener("click", () => choose(index));
    row.button.addEventListener("focus", () => choose(index));
    onRest(row.button, () => choose(index));
  });
  list.classList.add("is-live");
  choose(0);

  return {
    /** The part holds still while you scroll through the names, when all of it fits in the window. */
    fit() {
      part.classList.remove("is-held");
      list.style.setProperty("--slot", `${Math.max(...rows.map((row) => row.runs.offsetHeight))}px`);
      part.classList.toggle("is-held", !STILL.matches && text.offsetHeight <= window.innerHeight);
    },
    scroll() {
      if (!part.classList.contains("is-held")) return;
      const room = part.offsetHeight - text.offsetHeight;
      const passed = Math.min(0.999, Math.max(0, -part.getBoundingClientRect().top / room));
      const index = Math.floor(passed * rows.length);
      // Only a new step counts, so scrolling a little doesn't undo what you picked.
      if (index === scrolledTo) return;
      scrolledTo = index;
      choose(index);
    },
  };
}

/** The post at the reading line is the one on the board. */
function startNews(part) {
  const canvas = part.querySelector(".board");
  const board = createBoard(canvas, part.querySelector("h2"));
  if (!board) {
    canvas.remove();
    return undefined;
  }

  const posts = [...part.querySelectorAll("[data-cells]")];
  let chosen = -1;
  const choose = (index) => {
    if (index === chosen) return;
    const way = index > chosen ? 1 : -1;
    chosen = index;
    posts.forEach((post, other) => post.classList.toggle("is-on", other === index));
    board.show(posts[index].dataset.cells, "roll", way);
  };
  posts.forEach((post, index) => post.addEventListener("focusin", () => choose(index)));
  part.classList.add("is-live");

  const scroll = () => {
    const boxes = posts.map((post) => post.getBoundingClientRect());
    const isBeside = canvas.getBoundingClientRect().right <= boxes[0].left + 1;
    const line = window.innerHeight * (isBeside ? READING_LINE.beside : READING_LINE.under);
    const away = boxes.map((box) => Math.abs((box.top + box.bottom) / 2 - line));
    choose(away.indexOf(Math.min(...away)));
  };
  return { fit: scroll, scroll };
}

/** @returns {{ fit: () => void, scroll: () => void }} `fit` changes the height of the page, so call it before measuring */
export function startBoards() {
  const boards = [startNetworks(document.querySelector("#networks")), startNews(document.querySelector("#latest"))].filter(Boolean);
  return {
    fit: () => boards.forEach((board) => board.fit()),
    scroll: () => boards.forEach((board) => board.scroll()),
  };
}
