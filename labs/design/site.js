/* Shared behaviour of a site: theme, motion helpers, side panels. Load it before the page's own scripts. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const wide = matchMedia('(min-width: 1024px)');
  const ref = (name) => `var(${name})`;
  const CHARACTERS_PER_BEAT = 5;
  const EDGE_SHARE = 0.06;
  const LINEAR = [0, 0, 1, 1];

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const icon = (name, kind = 'control') => {
    const template = document.createElement('template');
    template.innerHTML = `<svg class="icon icon--${kind}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
    return template.content.firstChild;
  };
  const button = (label, look, onclick) => el('button', { type: 'button', className: `btn ${look}`, textContent: label, onclick });
  const wait = (time) => new Promise((resolve) => { setTimeout(resolve, time); });

  /* Motion is read from the tokens at play time, so reduced motion applies by itself. */
  const probe = el('span', { className: 'sr-only' });
  document.body.append(probe);
  const motion = (intent) => {
    probe.style.transitionDuration = ref(`--motion-${intent}-duration`);
    probe.style.transitionTimingFunction = ref(`--motion-${intent}-easing`);
    probe.style.paddingLeft = ref(`--motion-${intent}-distance`);
    const style = getComputedStyle(probe);
    const seconds = parseFloat(style.transitionDuration);
    const easing = style.transitionTimingFunction;
    /* seconds and curve are the same values in the form that GSAP and Motion take. */
    const curve = easing.match(/-?[\d.]+/g)?.map(Number) ?? LINEAR;
    return { duration: seconds * 1000, easing, distance: parseFloat(style.paddingLeft) || 0, seconds, curve };
  };
  const enter = (node, intent = 'enter') => {
    const { duration, easing, distance } = motion(intent);
    return node.animate([{ opacity: 0, transform: `translateY(${distance}px)` }, { opacity: 1, transform: 'none' }], { duration, easing });
  };
  const leave = (node) => {
    const { duration, easing, distance } = motion('exit');
    return node.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateY(${-distance}px)` }], { duration, easing, fill: 'forwards' });
  };
  /* The box glides from its old height to the new one. Clipped only while it moves, so focus rings stay whole. */
  const resizing = new WeakMap();
  const resize = (box, change) => {
    const before = box.getBoundingClientRect().height;
    resizing.get(box)?.cancel();
    change();
    const after = box.getBoundingClientRect().height;
    if (calm.matches || Math.abs(after - before) < 1) return;
    const { duration, easing } = motion('enter');
    const glide = box.animate([{ height: `${before}px`, overflow: 'clip' }, { height: `${after}px`, overflow: 'clip' }], { duration: duration * 2, easing });
    resizing.set(box, glide);
  };
  /* Types into a node. The whole text is there from the start, so screen readers and the layout never see half of it. */
  const type = async (node, text, alive = () => true) => {
    const typed = el('span');
    const rest = el('span', { className: 'untyped', textContent: text });
    node.replaceChildren(typed, rest);
    const pace = motion('feedback').duration / CHARACTERS_PER_BEAT;
    for (let at = 1; at <= text.length; at += 1) {
      if (calm.matches) at = text.length;
      typed.textContent = text.slice(0, at);
      rest.textContent = text.slice(at);
      await wait(pace);
      if (!alive()) return;
    }
  };

  /* Tells screen readers what changed. The page may bring its own #live. */
  const live = $('#live') ?? el('p', { className: 'sr-only', id: 'live', ariaLive: 'polite' });
  if (!live.isConnected) document.body.append(live);
  const say = (text) => { live.textContent = text; };

  $$('input[name="theme"]').forEach((input) => input.addEventListener('change', () => {
    const apply = () => { document.documentElement.dataset.theme = input.value; };
    if (document.startViewTransition) document.startViewTransition(apply);
    else apply();
  }));

  /* What a part does once it has scrolled into view; motion.js calls it. */
  const arrivals = new Map();
  const onArrive = (part, act) => { if (part) arrivals.set(part, act); };

  /* Side panels: buttons, the pointer at an edge, or arrival on a wide screen. */
  const setUpEdge = (stage) => {
    const sides = $$('.side', stage).map((side) => ({ side, toggle: $(`[aria-controls="${side.id}"]`, stage), shut: $('[data-shut]', side) }));
    const set = ({ side, toggle }, open) => {
      if (open && !wide.matches) sides.filter((other) => other.side !== side).forEach((other) => set(other, false));
      side.inert = !open;
      toggle.setAttribute('aria-expanded', String(open));
    };
    sides.forEach((entry) => {
      const { side, toggle, shut } = entry;
      const close = () => {
        set(entry, false);
        toggle.focus({ preventScroll: true });
      };
      toggle.addEventListener('click', () => {
        const open = side.inert;
        set(entry, open);
        /* On a small screen the panel covers its button, so focus goes along. */
        if (open && !wide.matches) shut.focus({ preventScroll: true });
      });
      shut.addEventListener('click', close);
      side.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
    });
    stage.addEventListener('pointermove', (event) => {
      if (event.pointerType !== 'mouse') return;
      const { left, width } = stage.getBoundingClientRect();
      const at = (event.clientX - left) / width;
      sides.filter(({ side }) => side.inert && (side.matches('.side--left') ? at < EDGE_SHARE : at > 1 - EDGE_SHARE)).forEach((entry) => set(entry, true));
    });
    onArrive(stage, () => { if (wide.matches) sides.forEach((entry) => set(entry, true)); });
  };
  $$('.edge').forEach(setUpEdge);

  window.Site = { $, $$, el, icon, button, wait, motion, calm, enter, leave, resize, type, say, onArrive, arrivals };
})();
