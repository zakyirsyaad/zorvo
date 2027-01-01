// The one screen behind the page: a small greyscale bitmap holding the name, a picture per
// project and the logo. The name makes way for a field's name when that field opens.
// One pixel here is one cell of the display that lens.js draws.

/** In the order of the page, which goes by field. */
export const PROJECTS = ["zorvo", "nervo", "foundling", "sealflare", "monicard"];

/** The lines of each field's name, by the id it has on the page. */
const FIELD_LINES = {
  "ai-agents": { wide: ["AI agents"], tall: ["AI", "agents"] },
  "web3-finance": { wide: ["Web3 & finance"], tall: ["Web3 &", "finance"] },
  security: { wide: ["Security"], tall: ["Security"] },
  games: { wide: ["Games"], tall: ["Games"] },
};
export const FIELDS = Object.keys(FIELD_LINES);
/** From one baseline to the next, in ems. */
const FIELD_LEADING = 0.98;

/** Width and height of a project's picture, in cells. */
export const PICTURE = 36;

/** The Zorvo symbol, from docs/brand/assets/zorvo-symbol.svg. It takes the place after the last project. */
const LOGO = { path: "M6 7l10 7-10 7M18 19l10 7-10 7M30 33h5", stroke: 3.6, scale: 0.9, center: 20.5, bottom: 34.8 };

const LAYOUTS = {
  wide: {
    width: 256,
    height: 124,
    lines: [{ text: "zorvo labs", x: 8, baseline: 52, width: 240 }],
    word: { x: 8, y: 14, width: 240, height: 40 },
    field: { x: 8, y: 6, width: 240, height: 62 },
    slots: [0, 1, 2, 3, 4, 5].map((index) => ({ x: 8 + index * 41, y: 78 })),
  },
  tall: {
    width: 128,
    height: 166,
    lines: [
      { text: "zorvo", x: 6, baseline: 32, width: 116 },
      { text: "labs", x: 6, baseline: 70, width: 90 },
    ],
    word: { x: 6, y: 6, width: 116, height: 66 },
    field: { x: 6, y: 6, width: 116, height: 72 },
    slots: [0, 1, 2, 3, 4, 5].map((index) => ({ x: 6 + (index % 3) * 40, y: 84 + Math.floor(index / 3) * 42 })),
  },
};

const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
/** How far `value` has come between two points, from 0 to 1. */
const between = (value, from, to) => clamp((value - from) / (to - from));

/** Four prompts write at their own speed; then one is kept and the others dim. */
function drawZorvo(dot, progress) {
  const kept = 1;
  const choice = between(progress, 0.72, 0.95);
  const speeds = [0.9, 1.25, 0.75, 1.05];
  const words = [
    [[0, 7], [9, 4], [15, 9], [1, 11], [14, 5]],
    [[0, 4], [6, 10], [18, 6], [1, 6], [9, 13]],
    [[0, 9], [11, 6], [19, 4], [1, 4], [7, 8]],
    [[0, 5], [7, 5], [14, 10], [1, 14], [17, 3]],
  ];
  words.forEach((row, index) => {
    const top = 2 + index * 9;
    const light = index === kept ? 1 : 1 - choice * 0.8;
    [[0, 0], [1, 1], [2, 2], [1, 3], [0, 4]].forEach(([x, y]) => dot(1 + x, top + y, 2, 1, light));
    let written = between(progress * speeds[index], 0.05, 0.62) * 48;
    row.forEach(([x, length], word) => {
      const shown = Math.min(length, Math.floor(written));
      written -= length;
      if (shown > 0) dot(7 + x, top + (word < 3 ? 1 : 3), shown, 1, light * 0.85);
    });
  });
  if (choice > 0) {
    const top = 2 + kept * 9 - 2;
    const reach = Math.round(36 * choice);
    dot(0, top, reach, 1, 0.55);
    dot(36 - reach, top + 8, reach, 1, 0.55);
  }
}

/** A price falls through a stop line, and an order fills on a second chain. */
function drawNervo(dot, progress) {
  const price = [5, 6, 4, 5, 7, 6, 8, 7, 6, 8, 10, 9, 11, 10, 12, 11, 13, 14, 13, 15, 16, 18, 19, 21, 20, 22, 21, 22];
  const stop = 17;
  const crossing = 21;
  for (let x = 0; x < 36; x += 3) dot(x, stop, 2, 1, 0.4);
  const reached = Math.floor(between(progress, 0.02, 0.72) * price.length);
  price.slice(0, reached).forEach((y, x) => {
    const before = x > 0 ? price[x - 1] : y;
    const top = Math.min(before, y);
    dot(x + 1, top, 1, Math.abs(before - y) + 1, x > crossing ? 0.45 : 1);
  });
  const fired = between(progress, 0.6, 0.86);
  if (fired <= 0) return;
  dot(crossing, stop - 1, 3, 3, 1);
  dot(crossing + 1, stop + 2, 1, Math.round(fired * 10), 0.7);
  const filled = between(progress, 0.8, 0.98);
  dot(2, 32, 32, 1, 0.3);
  if (filled > 0) dot(crossing + 1 - Math.round(filled * 7), 29, 1 + Math.round(filled * 14), 5, 1);
}

/** Bars rise inside a closed vault. None passes the cap, and the way out stays open. */
function drawFoundling(dot, progress) {
  const wall = 0.75;
  dot(1, 1, 34, 2, wall);
  dot(1, 33, 34, 2, wall);
  dot(1, 1, 2, 34, wall);
  dot(33, 1, 2, 22, wall);
  dot(33, 30, 2, 5, wall);
  const cap = 12;
  for (let x = 5; x < 31; x += 3) dot(x, cap - 1, 2, 1, 0.5);
  [9, 15, 26, 19, 30].forEach((wanted, index) => {
    const height = Math.round(wanted * between(progress, 0.04 + index * 0.08, 0.46 + index * 0.08));
    const allowed = Math.min(height, 31 - cap);
    const isStopped = height > allowed;
    if (allowed > 0) dot(5 + index * 5, 31 - allowed, 3, allowed, isStopped ? 1 : 0.6);
  });
  const leaving = between(progress, 0.8, 1);
  if (leaving > 0) dot(29 + Math.round(leaving * 5), 26, 2, 2, 1);
}

/** The signs on the cards: water, fire and lightning. */
const ELEMENTS = {
  water: [".XX.", "XXXX", "XXXX", ".XX."],
  fire: ["..X.", ".XX.", "XXXX", ".XX."],
  lightning: ["..XX", ".XX.", "XXX.", "X..."],
};

/** One card of 10 by 14 cells, with its sign and how much health it has left (0 to 1). */
function drawCard(dot, x, y, element, health, light) {
  dot(x, y, 10, 1, light);
  dot(x, y + 13, 10, 1, light);
  dot(x, y + 1, 1, 12, light);
  dot(x + 9, y + 1, 1, 12, light);
  ELEMENTS[element].forEach((line, row) => {
    [...line].forEach((sign, column) => {
      if (sign === "X") dot(x + 3 + column, y + 3 + row, 1, 1, light);
    });
  });
  dot(x + 2, y + 10, 6, 1, light * 0.3);
  dot(x + 2, y + 10, Math.round(6 * health), 1, light);
}

/** Two boards of three cards. The lower three strike the front card together, and it goes out. */
function drawMonicard(dot, progress) {
  const columns = [0, 13, 26];
  const hit = between(progress, 0.7, 0.9);
  const theirs = ["water", "fire", "lightning"];
  const ours = ["fire", "water", "lightning"];
  columns.forEach((x, index) => {
    if (progress > 0.04 + index * 0.1) {
      const isFront = index === 1;
      drawCard(dot, x, 0, theirs[index], isFront ? 1 - hit : 1, isFront ? 0.6 - hit * 0.42 : 0.6);
    }
    if (progress > 0.09 + index * 0.1) drawCard(dot, x, 22, ours[index], 1, 1);
    const strike = Math.round(between(progress, 0.44 + index * 0.08, 0.62 + index * 0.08) * 6);
    for (let step = 0; step < strike; step += 1) {
      const across = x + 4 + ((17 - x - 4) * step) / 6;
      dot(Math.round(across), 20 - step, 2, 1, 1);
    }
  });
}

/** Twelve jurors vote in secret around a contract, then the votes open and those in favour reach it. */
function drawSealflare(dot, progress) {
  const center = 17.5;
  const jurors = 12;
  const against = new Set([2, 7, 8]);
  const present = between(progress, 0.02, 0.36) * jurors;
  const opened = between(progress, 0.42, 0.78) * jurors;
  const read = between(progress, 0.7, 1);
  for (let index = 0; index < jurors; index += 1) {
    if (index >= present) break;
    const angle = (index / jurors) * Math.PI * 2 - Math.PI / 2;
    const x = Math.round(center + Math.cos(angle) * 15) - 2;
    const y = Math.round(center + Math.sin(angle) * 15) - 2;
    if (index < opened && !against.has(index)) {
      dot(x, y, 4, 4, 1);
      const reach = Math.round(between(progress, 0.5 + index * 0.03, 0.62 + index * 0.03) * 3);
      for (let step = 0; step < reach; step += 1) {
        const radius = 11.5 - step * 1.3;
        dot(Math.round(center - 0.5 + Math.cos(angle) * radius), Math.round(center - 0.5 + Math.sin(angle) * radius), 1, 1, 0.7);
      }
      continue;
    }
    const light = index < opened ? 0.28 : 0.55;
    dot(x, y, 4, 1, light);
    dot(x, y + 3, 4, 1, light);
    dot(x, y + 1, 1, 2, light);
    dot(x + 3, y + 1, 1, 2, light);
  }
  const page = 0.4 + read * 0.6;
  dot(13, 12, 10, 1, page);
  dot(13, 23, 10, 1, page);
  dot(13, 13, 1, 10, page);
  dot(22, 13, 1, 10, page);
  [6, 4, 6, 3].forEach((length, row) => dot(15, 14 + row * 2, length, 1, page * 0.75));
}

const PICTURES = { zorvo: drawZorvo, nervo: drawNervo, foundling: drawFoundling, monicard: drawMonicard, sealflare: drawSealflare };

/**
 * @param {"wide" | "tall"} shape
 * @returns the bitmap, where things are on it, and `draw`
 */
export function createWorld(shape) {
  const layout = LAYOUTS[shape];
  const canvas = document.createElement("canvas");
  canvas.width = layout.width;
  canvas.height = layout.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const slot = layout.slots[PROJECTS.length];
  const logo = { x: slot.x + LOGO.center * LOGO.scale, y: slot.y + LOGO.bottom * LOGO.scale };

  const fill = (x, y, width, height, light) => {
    context.fillStyle = `rgba(255, 255, 255, ${clamp(light)})`;
    context.fillRect(x, y, width, height);
  };

  const drawLogo = (light) => {
    if (light <= 0.01) return;
    context.save();
    context.translate(slot.x, slot.y);
    context.scale(LOGO.scale, LOGO.scale);
    context.strokeStyle = `rgba(255, 255, 255, ${light})`;
    context.lineWidth = LOGO.stroke;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.stroke(new Path2D(LOGO.path));
    context.restore();
  };

  const drawWord = (light) => {
    if (light <= 0.01) return;
    context.fillStyle = `rgba(255, 255, 255, ${light})`;
    context.letterSpacing = "-0.04em";
    layout.lines.forEach((line) => {
      context.font = '600 100px "Instrument Sans", sans-serif';
      const size = (100 * line.width) / context.measureText(line.text).width;
      context.font = `600 ${size}px "Instrument Sans", sans-serif`;
      context.fillText(line.text, line.x, line.baseline);
    });
  };

  /** A field's name, as large as its room allows, and the cells it takes up. */
  const fields = FIELDS.map((id) => {
    const lines = FIELD_LINES[id][shape];
    const room = layout.field;
    context.letterSpacing = "-0.04em";
    context.font = '600 100px "Instrument Sans", sans-serif';
    const measured = lines.map((text) => context.measureText(text));
    const widest = Math.max(...measured.map((line) => line.width)) / 100;
    const ascent = measured[0].actualBoundingBoxAscent / 100;
    const tall = ascent + (lines.length - 1) * FIELD_LEADING + measured.at(-1).actualBoundingBoxDescent / 100;
    const size = Math.min(room.width / widest, room.height / tall);
    return { lines, size, baseline: room.y + ascent * size, x: room.x, y: room.y, width: widest * size, height: tall * size };
  });

  const drawField = (field, light) => {
    if (light <= 0.01) return;
    context.fillStyle = `rgba(255, 255, 255, ${light})`;
    context.letterSpacing = "-0.04em";
    context.font = `600 ${field.size}px "Instrument Sans", sans-serif`;
    field.lines.forEach((text, line) => context.fillText(text, field.x, field.baseline + line * FIELD_LEADING * field.size));
  };

  /**
   * @param {{ word: number, field: number[], logo: number, lit: number[], progress: number[] }} frame
   *   how bright each part is, and how far each picture has come
   */
  const draw = (frame) => {
    context.fillStyle = "#000";
    context.fillRect(0, 0, layout.width, layout.height);
    // They share the same cells, so one goes out before the other comes on.
    drawWord(frame.word * (1 - between(Math.max(...frame.field), 0, 0.5)));
    fields.forEach((field, index) => drawField(field, between(frame.field[index], 0.5, 1)));
    drawLogo(frame.logo);
    PROJECTS.forEach((name, index) => {
      const light = frame.lit[index];
      if (light <= 0.01) return;
      const { x, y } = layout.slots[index];
      PICTURES[name]((left, top, width, height, value) => fill(x + left, y + top, width, height, value * light), frame.progress[index]);
    });
  };

  return { canvas, draw, logo, word: layout.word, fields, slots: layout.slots, width: layout.width, height: layout.height };
}
