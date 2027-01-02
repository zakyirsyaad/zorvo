// A piece of the display that shows one short text in lit cells and can change it: typed in like a
// prompt, rolled like a counter, or seen too close and stepped back from. Cells under the pointer
// light up and fade.
import { createLens } from "./lens.js";

const STILL = matchMedia("(prefers-reduced-motion: reduce)");
const FONT = '"Instrument Sans", sans-serif';
/** The bitmap, in cells: wide and high enough for the pointer to have something to light. */
const WIDTH = 240;
const HEIGHT = 64;
/** Where a text starts, and how high a capital letter is. */
const LEFT = 10;
const CAPITAL = 20;
/** How much of the canvas's height a text may take up. */
const FILL = 0.74;
/** Between a logo and the name after it, in cells. */
const LOGO_GAP = 7;
const CURSOR = { gap: 2, width: 8, height: 3 };
const TYPE_MS = 45;
const ROLL_MS = 460;
const ROLL_ROWS = 34;
const ZOOM_MS = 520;
const STEP_BACK = { ms: 1100, tooClose: 1.9 };
const TRAIL = { ms: 900, light: 0.55 };
const EVERYWHERE = [-0.2, -0.2, 1.2, 1.2];

const clamp = (value) => Math.min(1, Math.max(0, value));
const settle = (amount) => 1 - (1 - amount) ** 3;

export const fontReady = () => document.fonts.load(`600 40px ${FONT}`).catch(() => undefined);

/** The shapes of an inline SVG of plain paths, as something the board can draw. */
export function readLogo(svg) {
  const { x, y, width, height } = svg.viewBox.baseVal;
  const scale = CAPITAL / height;
  const shapes = [...svg.querySelectorAll("path")].map((path) => ({
    path: new Path2D(path.getAttribute("d")),
    rule: path.getAttribute("fill-rule") ?? "nonzero",
  }));
  return { x, y, scale, width: width * scale, shapes };
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {Element} aligned the text starts at this element's left edge
 * @returns {{ show: (text: string, how: "type" | "roll" | "open", way?: 1 | -1, logo?: object) => void } | undefined}
 *   undefined when the browser has no WebGL
 */
export function createBoard(canvas, aligned) {
  const lens = createLens(canvas);
  if (!lens) return undefined;

  const bitmap = document.createElement("canvas");
  bitmap.width = WIDTH;
  bitmap.height = HEIGHT;
  const context = bitmap.getContext("2d");
  const world = { canvas: bitmap, width: WIDTH, height: HEIGHT };
  context.letterSpacing = "-0.03em";
  context.font = `600 100px ${FONT}`;
  const size = (100 * CAPITAL) / context.measureText("H").actualBoundingBoxAscent;
  context.font = `600 ${size}px ${FONT}`;

  /** A text, where its baseline is, and where the cursor stands after each letter. */
  const lay = (text, hasCursor, logo) => {
    const box = context.measureText(text);
    const height = box.actualBoundingBoxAscent + box.actualBoundingBoxDescent;
    const before = logo ? Math.round(logo.width) + LOGO_GAP : 0;
    const ends = [...text].map((_, index) => context.measureText(text.slice(0, index + 1)).width);
    return {
      text,
      logo,
      hasCursor,
      ends,
      // The empty space a letter brings along on its left, taken off so it stands on the edge.
      start: LEFT + before + box.actualBoundingBoxLeft,
      height,
      width: before + box.actualBoundingBoxLeft + box.actualBoundingBoxRight + (hasCursor ? CURSOR.gap + CURSOR.width : 0),
      baseline: Math.round((HEIGHT - height) / 2 + box.actualBoundingBoxAscent),
    };
  };

  let now;
  let before;
  let how = "open";
  let way = 1;
  let changed = 0;
  let cellBefore = 0;
  let view = { cell: 0, edge: 0 };
  let trail = [];
  let frame = 0;

  const fit = (word) => {
    const { clientWidth: width, clientHeight: height } = canvas;
    const edge = Math.max(0, aligned.getBoundingClientRect().left - canvas.getBoundingClientRect().left);
    return { edge, cell: Math.min((width - edge * 2) / word.width, (height * FILL) / word.height) };
  };

  const drawWord = (word, letters, down, light) => {
    context.fillStyle = `rgba(255, 255, 255, ${light})`;
    if (word.logo) {
      const { x, y, scale, shapes } = word.logo;
      context.save();
      context.translate(LEFT, word.baseline + down - CAPITAL);
      context.scale(scale, scale);
      context.translate(-x, -y);
      shapes.forEach(({ path, rule }) => context.fill(path, rule));
      context.restore();
    }
    context.fillText(word.text.slice(0, letters), word.start, word.baseline + down);
    if (!word.hasCursor) return;
    const end = letters > 0 ? word.ends[letters - 1] + CURSOR.gap : 0;
    context.fillRect(Math.round(word.start + end), word.baseline + down - CURSOR.height, CURSOR.width, CURSOR.height);
  };

  const paint = (time) => {
    const place = fit(now);
    // A canvas that isn't on the page yet has no size. The observer below paints it once it has one.
    if (place.cell <= 0) return false;
    const passed = STILL.matches ? Infinity : time - changed;
    const typed = how === "type" ? Math.min(now.text.length, Math.floor(passed / TYPE_MS)) : now.text.length;
    const rolled = how === "roll" && before ? settle(clamp(passed / ROLL_MS)) : 1;

    context.fillStyle = "#000";
    context.fillRect(0, 0, WIDTH, HEIGHT);
    if (rolled < 1) drawWord(before, before.text.length, -way * Math.round(rolled * ROLL_ROWS), 1 - rolled);
    drawWord(now, typed, way * Math.round((1 - rolled) * ROLL_ROWS), rolled);

    trail = trail.filter((spot) => time - spot.at < TRAIL.ms);
    context.globalCompositeOperation = "lighten";
    trail.forEach((spot) => {
      const light = Math.round(255 * TRAIL.light * (1 - (time - spot.at) / TRAIL.ms));
      context.fillStyle = `rgb(${light}, ${light}, ${light})`;
      context.fillRect(spot.x, spot.y, 2, 2);
    });
    context.globalCompositeOperation = "source-over";

    const isOpening = how === "open";
    const moved = settle(clamp(passed / (isOpening ? STEP_BACK.ms : ZOOM_MS)));
    const start = isOpening ? place.cell * STEP_BACK.tooClose : cellBefore || place.cell;
    view = { edge: place.edge, cell: start * (place.cell / start) ** moved };

    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const [wide, high] = [Math.round(canvas.clientWidth * scale), Math.round(canvas.clientHeight * scale)];
    if (canvas.width !== wide || canvas.height !== high) Object.assign(canvas, { width: wide, height: high });
    lens.render(world, { x: LEFT, y: HEIGHT / 2, cell: view.cell * scale, anchorX: view.edge / canvas.clientWidth, anchorY: 0.5, window: EVERYWHERE, frame: 0 });
    return moved < 1 || rolled < 1 || typed < now.text.length || trail.length > 0;
  };

  const tick = (time) => {
    frame = paint(time) ? requestAnimationFrame(tick) : 0;
  };
  const wake = () => {
    if (!frame && now) frame = requestAnimationFrame(tick);
  };

  let last;
  canvas.addEventListener("pointermove", (event) => {
    if (STILL.matches || !view.cell) return;
    const x = LEFT + (event.offsetX - view.edge) / view.cell;
    const y = HEIGHT / 2 + (event.offsetY - canvas.clientHeight / 2) / view.cell;
    // A fast pointer skips cells, so the ones on the way are lit as well.
    const steps = last ? Math.min(40, Math.ceil(Math.hypot(x - last.x, y - last.y))) : 1;
    const from = last ?? { x, y };
    const at = performance.now();
    const spots = Array.from({ length: steps }, (_, step) => {
      const share = (step + 1) / steps;
      return { x: Math.floor(from.x + (x - from.x) * share), y: Math.floor(from.y + (y - from.y) * share), at };
    });
    trail = [...trail, ...spots].slice(-400);
    last = { x, y };
    wake();
  });
  canvas.addEventListener("pointerleave", () => { last = undefined; });
  canvas.addEventListener("webglcontextrestored", wake);
  new ResizeObserver(wake).observe(canvas);

  return {
    show(text, next, direction = 1, logo = undefined) {
      if (now?.text === text && how === next) return;
      before = now;
      // Nothing to zoom from the first time.
      cellBefore = before ? view.cell : 0;
      now = lay(text, next === "type", logo);
      how = next;
      way = direction;
      changed = performance.now();
      wake();
    },
  };
}
