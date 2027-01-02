// Ties the camera to the scroll position. Every part of the page has a few stops, each saying where
// the camera is and what is lit; between two stops everything moves from one to the other.
import { startBoards } from "./boards.js";
import { createLens } from "./lens.js";
import { createWorld, FIELDS, PICTURE, PROJECTS } from "./world.js";

/** Same condition as in labs.css: wide enough for text beside the picture, tall enough to hold it still. */
const PINNED = matchMedia("(min-width: 1100px) and (min-height: 620px)");
const STILL = matchMedia("(prefers-reduced-motion: reduce)");
/** More pixels than this cost battery and show nothing new. */
const MAX_PIXELS = 2_600_000;
/** How much of the logo fits in the first screen: this many rows of cells, or on a phone columns. The rest is cut off. */
const LOGO_ROWS = 20;
const LOGO_COLUMNS = 27;
const EVERYWHERE = [-0.2, -0.2, 1.2, 1.2];

const canvas = document.querySelector("#screen");
const parts = [...document.querySelectorAll("[data-part]")];

/** Parts that slide over the picture instead of standing beside it. */
const hasOwnGround = (part) => ["also", "board"].includes(part.dataset.part);

const mix = (from, to, amount) => from + (to - from) * amount;
const ease = (amount) => amount * amount * (3 - 2 * amount);
const only = (index, value = 1) => PROJECTS.map((_, other) => (other === index ? value : 0));
const onlyField = (index, value = 1) => FIELDS.map((_, other) => (other === index ? value : 0));

/** One stop. `cell` is in CSS pixels; its logarithm is what moves, so a zoom feels even. */
const stop = (camera, lights) => ({
  x: camera.x,
  y: camera.y,
  zoom: Math.log(camera.cell),
  anchorX: camera.anchorX ?? 0.5,
  anchorY: camera.anchorY ?? 0.5,
  window: camera.window ?? EVERYWHERE,
  frame: camera.frame ?? 0,
  word: lights.word ?? 0,
  field: lights.field ?? onlyField(-1),
  logo: lights.logo ?? 0,
  lit: lights.lit ?? only(-1),
  progress: lights.progress ?? only(-1),
});

const blend = (from, to, amount) => {
  const numbers = (key) => from[key].map((value, index) => mix(value, to[key][index], amount));
  const number = (key) => mix(from[key], to[key], amount);
  return {
    x: number("x"),
    y: number("y"),
    zoom: number("zoom"),
    anchorX: number("anchorX"),
    anchorY: number("anchorY"),
    window: numbers("window"),
    frame: number("frame"),
    word: number("word"),
    field: numbers("field"),
    logo: number("logo"),
    lit: numbers("lit"),
    progress: numbers("progress"),
  };
};

/** Where each project's picture sits on the page when there is room beside the text. */
const PLACES = {
  zorvo: (width, height) => ({ side: Math.min(width * 0.64, height * 1.12), anchorX: 0.82, anchorY: 0.5, window: [0.49, -0.2, 1.2, 1.2] }),
  nervo: (width, height) => ({ side: Math.min(width * 0.5, height * 0.86), anchorX: 0.26, anchorY: 0.5, window: [-0.2, -0.2, 0.52, 1.2] }),
  foundling: (width, height, room) => ({ side: Math.min(width * 0.6, height * (room - 0.12)), anchorX: 0.5, anchorY: room / 2, window: [-0.2, -0.2, 1.2, room + 0.02] }),
  monicard: (width, height) => ({ side: Math.min(width * 0.44, height * 0.84), anchorX: 0.74, anchorY: 0.5, window: [0.51, -0.2, 1.2, 1.2] }),
  sealflare: (width, height) => ({ side: Math.min(width * 0.48, height * 0.84), anchorX: 0.26, anchorY: 0.5, window: [-0.2, -0.2, 0.52, 1.2] }),
};

const placeOf = (name, isPinned, width, height, room) => {
  if (isPinned) return PLACES[name](width, height, room);
  const side = Math.min(width * 0.84, height * 0.5);
  return { side, anchorX: 0.5, anchorY: 0.06 + side / 2 / height, window: EVERYWHERE };
};

/** The stops of one part, as [how far through the part, stop]. `room` is the share of the window above its text. */
function stopsOf(part, world, isPinned, width, height, room) {
  const { logo, word } = world;
  const name = part.dataset.part;
  if (name === "start") {
    const edge = isPinned ? Math.min(0.47, room - 0.06) : room - 0.03;
    const cell = isPinned ? (height * edge) / LOGO_ROWS : width / LOGO_COLUMNS;
    const camera = { x: logo.x, y: logo.y, anchorX: isPinned ? 0.6 : 0.5, anchorY: edge };
    return [
      [0, stop({ ...camera, cell }, { logo: 1 })],
      [1, stop({ ...camera, cell: cell / 1.4 }, { logo: 1 })],
    ];
  }
  if (name === "name") {
    const center = { x: word.x + word.width / 2, y: word.y + word.height / 2, anchorY: isPinned ? 0.4 : 0.32 };
    return [
      [0, stop({ ...center, x: word.x + word.width * 0.36, cell: width / (word.width * 0.5) }, { word: 1, logo: 0.4 })],
      [0.8, stop({ ...center, cell: width / (word.width * 1.07) }, { word: 1 })],
      [1, stop({ ...center, cell: width / (word.width * 1.07) }, { word: 1 })],
    ];
  }
  if (name === "field") {
    const index = FIELDS.indexOf(part.dataset.field);
    const box = world.fields[index];
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2, anchorY: isPinned ? Math.max(0.3, room / 2) : 0.32 };
    const cell = Math.min(width / (box.width * 1.07), (height * (isPinned ? room - 0.12 : 0.44)) / box.height);
    return [
      [0, stop({ ...center, x: box.x + box.width * 0.36, cell: cell * 2 }, { field: onlyField(index) })],
      [0.72, stop({ ...center, cell }, { field: onlyField(index) })],
      [1, stop({ ...center, cell }, { field: onlyField(index) })],
    ];
  }
  // These two have a board of their own (boards.js) and a dark ground. The first slides over the lab's
  // name, which stays lit where it is; behind the second it goes out, before the first field comes on.
  if (name === "board") {
    const camera = { x: word.x + word.width / 2, y: word.y + word.height / 2, anchorY: isPinned ? 0.4 : 0.32, cell: width / (word.width * 1.07) };
    return [[0, stop(camera, { word: part.id === "networks" ? 1 : 0 })]];
  }
  // A list has no picture. On a wide screen the name of its field glows in the room above it.
  if (name === "also") {
    const index = FIELDS.indexOf(part.dataset.field);
    const box = world.fields[index];
    const above = Math.max(0.12, 1 - part.offsetHeight / height);
    const hasRoom = isPinned && above > 0.2;
    const cell = isPinned ? Math.min(width / (box.width * 1.07), (height * above * 0.62) / box.height) : width / (box.width * 1.07);
    const camera = { x: box.x + box.width / 2, y: box.y + box.height / 2, cell, anchorY: isPinned ? above / 2 : 0.32 };
    return [[0, stop(camera, hasRoom ? { field: onlyField(index, 0.68) } : {})]];
  }
  if (name === "next") {
    const share = isPinned ? room - 0.1 : 0.5;
    const cell = Math.min((width * 0.93) / world.width, (height * share) / world.height);
    const anchorY = (isPinned ? 0.05 : 0.04) + (cell * world.height) / 2 / height;
    const lights = { word: 1, lit: PROJECTS.map(() => 0.95), progress: PROJECTS.map(() => 1), logo: 1 };
    return [
      [0, stop({ x: logo.x, y: logo.y - 14, cell: cell * 3.4, anchorY }, { ...lights, word: 0.6 })],
      [0.7, stop({ x: world.width / 2, y: world.height / 2, cell, anchorY, frame: 1 }, lights)],
      [1, stop({ x: world.width / 2, y: world.height / 2, cell, anchorY, frame: 1 }, lights)],
    ];
  }
  const index = PROJECTS.indexOf(name);
  const slot = world.slots[index];
  const place = placeOf(name, isPinned, width, height, room);
  const center = { x: slot.x + PICTURE / 2, y: slot.y + PICTURE / 2, anchorX: place.anchorX, anchorY: place.anchorY, window: place.window };
  const cell = place.side / PICTURE;
  return [
    [0, stop({ ...center, cell: cell * 1.9 }, { lit: only(index), progress: only(index, 0.3) })],
    [0.78, stop({ ...center, cell }, { lit: only(index), progress: only(index) })],
    [1, stop({ ...center, cell }, { lit: only(index), progress: only(index) })],
  ];
}

/** How much of the window is free above the text of a part, in pixels. */
function roomAbove(part) {
  const text = part.querySelector("[data-text]");
  // On a wide screen the text box fills the window, so the first thing in it says where the text starts.
  // A heading only screen readers get is one pixel high and says nothing about the room.
  const seen = [...text.children].filter((child) => child.offsetHeight > 1);
  const first = PINNED.matches && seen.length > 0 ? Math.min(...seen.map((child) => child.getBoundingClientRect().top)) : text.getBoundingClientRect().top;
  return first - (PINNED.matches ? text : part).getBoundingClientRect().top;
}

/** Everything that depends on the size of the window. */
function measure() {
  const isPinned = PINNED.matches;
  const width = document.documentElement.clientWidth;
  const height = canvas.offsetHeight;
  const world = createWorld(isPinned ? "wide" : "tall");
  const route = parts.flatMap((part) => {
    const top = part.getBoundingClientRect().top + window.scrollY;
    // Pinned parts hold still while they play. The others play while they come up the screen.
    // A list is as tall as what is in it, and is there once its end has come into the window.
    const isList = hasOwnGround(part);
    const early = isList ? Math.max(0, height - part.offsetHeight) : 0;
    const from = isPinned || top === 0 ? top - early : top - height * 0.62;
    const to = isPinned ? top + part.offsetHeight - height : top;
    const length = top === 0 && !isPinned ? height * 0.3 : to - from;
    return stopsOf(part, world, isPinned, width, height, roomAbove(part) / height).map(([share, state]) => {
      const at = from + share * length;
      // Without pinning, a picture comes in with the gap above its text and then holds still under it.
      const below = isPinned ? 0 : Math.max(0, top - at) / height;
      return { part, at, below, state };
    });
  });
  const scale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_PIXELS / (width * height)));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  return { isPinned, width, height, world, route, scale };
}

/** Where to scroll so that a part is complete and its text can be read. */
function restOf(view, part) {
  if (!view.isPinned || STILL.matches) return part.getBoundingClientRect().top + window.scrollY;
  const stops = view.route.filter((entry) => entry.part === part);
  return stops.length > 2 ? stops[1].at + 2 : stops[0].at;
}

/** The same state with its picture moved down by a share of the window height. */
const lower = (state, below) => ({ ...state, anchorY: state.anchorY + below });

function stateAt(view, scroll) {
  const { route } = view;
  if (STILL.matches) {
    const middle = scroll + view.height / 2;
    const current = parts.findLast((part) => part.getBoundingClientRect().top + window.scrollY <= middle) ?? parts[0];
    const stops = route.filter((entry) => entry.part === current);
    const { state } = stops[current.dataset.part === "start" ? 0 : stops.length - 1];
    const below = current.getBoundingClientRect().top / view.height;
    return lower(state, view.isPinned ? below : Math.max(0, below));
  }
  const next = route.findIndex((entry) => entry.at > scroll);
  if (next === -1) return route.at(-1).state;
  // Safari scrolls past the top when it bounces.
  const from = route[Math.max(0, next - 1)];
  const to = route[next];
  const passed = Math.max(0, (scroll - from.at) / (to.at - from.at));
  // Without pinning, the old picture stays until its text has covered most of it.
  const amount = !view.isPinned && from.part !== to.part ? Math.max(0, passed * 1.8 - 0.8) : passed;
  return lower(blend(from.state, to.state, ease(amount)), mix(from.below, to.below, amount));
}

/** Text leaves before the next picture comes under it. */
function fadeTexts(view) {
  parts.forEach((part) => {
    const text = part.querySelector("[data-text]");
    // A list has its own dark ground, so it can pass over the picture as it is.
    if (!view.isPinned || hasOwnGround(part)) {
      text.style.opacity = "";
      return;
    }
    const box = part.getBoundingClientRect();
    const away = Math.max(box.top, view.height - box.bottom, 0) / view.height;
    const isLast = part === parts.at(-1);
    text.style.opacity = String(1 - ease(Math.min(1, Math.max(0, (away - (isLast ? 0.2 : 0.1)) / (isLast ? 0.3 : 0.24)))));
  });
}

function start(lens) {
  // The parts only get their extra height once there is something to play in it.
  document.documentElement.classList.add("is-lit");
  const boards = startBoards();
  boards.fit();
  let view = measure();
  let position = window.scrollY;
  let frame = 0;
  let before = 0;

  const paint = () => {
    const state = stateAt(view, position);
    view.world.draw(state);
    lens.render(view.world, { ...state, cell: Math.exp(state.zoom) * view.scale });
  };

  const tick = (now) => {
    const target = window.scrollY;
    const passed = Math.min(0.05, (now - before) / 1000);
    before = now;
    position = STILL.matches ? target : mix(position, target, 1 - Math.exp(-passed * 11));
    const hasArrived = Math.abs(target - position) < 0.4;
    if (hasArrived) position = target;
    paint();
    frame = hasArrived ? 0 : requestAnimationFrame(tick);
  };

  const wake = () => {
    if (frame) return;
    before = performance.now() - 16;
    frame = requestAnimationFrame(tick);
  };

  const remeasure = () => {
    boards.fit();
    view = measure();
    // The browser scrolls to a part by itself when its address is opened or typed: make it stop where goTo does.
    parts.forEach((part) => {
      const top = part.getBoundingClientRect().top + window.scrollY;
      part.style.scrollMarginTop = `${top - restOf(view, part)}px`;
    });
    position = window.scrollY;
    fadeTexts(view);
    paint();
  };

  const goTo = (part, behavior) => {
    window.scrollTo({ top: restOf(view, part), behavior: STILL.matches ? "instant" : behavior });
  };

  window.addEventListener("scroll", () => {
    fadeTexts(view);
    boards.scroll();
    wake();
  }, { passive: true });
  window.addEventListener("resize", () => {
    const isSameSize = view.width === document.documentElement.clientWidth && view.height === canvas.offsetHeight;
    if (!isSameSize) remeasure();
  });
  STILL.addEventListener("change", remeasure);

  document.addEventListener("click", (event) => {
    const link = event.target.closest('a[href^="#"]');
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const part = parts.find((entry) => `#${entry.id}` === link.hash);
    if (!part) return;
    event.preventDefault();
    history.pushState(null, "", link.hash);
    goTo(part, "smooth");
    part.querySelector("h1, h2, h3").focus({ preventScroll: true });
  });
  window.addEventListener("popstate", () => {
    const part = parts.find((entry) => `#${entry.id}` === location.hash) ?? parts[0];
    goTo(part, "instant");
  });
  // Tab can land on a link of a part that is still off screen or faded: show that part whole.
  document.addEventListener("focusin", (event) => {
    const part = event.target.closest?.("[data-part]");
    if (!part || !view.isPinned || !event.target.matches(":focus-visible") || event.target.matches("h1, h2, h3")) return;
    if (Number(part.querySelector("[data-text]").style.opacity || 1) < 0.95) goTo(part, "instant");
  });

  // lens.js listens first, so it is ready again by now.
  canvas.addEventListener("webglcontextrestored", paint);
  remeasure();
  const asked = parts.find((entry) => `#${entry.id}` === location.hash);
  if (asked) goTo(asked, "instant");
}

// The name is drawn as text on the bitmap, so its font has to be there first.
document.fonts.load('600 40px "Instrument Sans"').catch(() => undefined).then(() => {
  const lens = createLens(canvas);
  if (lens) start(lens);
});
