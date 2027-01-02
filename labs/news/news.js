// The lit cells at the top of every News page.
import { createBoard, fontReady } from "../board.js";

const canvas = document.querySelector("[data-cells]");

fontReady().then(() => {
  const board = createBoard(canvas, document.querySelector("h1"));
  // Without WebGL there is nothing to show, and the text below says the same.
  if (!board) return canvas.remove();
  board.show(canvas.dataset.cells, "open");
  document.documentElement.classList.add("is-lit");
});
