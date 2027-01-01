/* Shared behaviour: theme, density, menus, dialogs, toasts, tabs. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const root = document.documentElement;

  const icon = (name, kind = '') => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    svg.setAttribute('class', `icon${kind ? ` icon--${kind}` : ''}`);
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
  };
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const token = (name) => getComputedStyle(root).getPropertyValue(name).trim();
  const milliseconds = (name) => {
    const value = token(name);
    return parseFloat(value) * (value.endsWith('ms') ? 1 : 1000);
  };

  /* site.js already handles the theme where it is loaded. */
  $$(window.Site ? 'input[name="density"]' : 'input[name="theme"], input[name="density"]').forEach((input) => input.addEventListener('change', () => {
    root.dataset[input.name] = input.value;
    document.dispatchEvent(new CustomEvent('tokenschange'));
  }));

  /* Toast: one at a time; the timer waits while the pointer or focus is on it. */
  let toastTimer;
  const toast = (message, action) => {
    let returnTo = document.activeElement;
    const close = () => {
      clearTimeout(toastTimer);
      const hadFocus = box.contains(document.activeElement);
      $('#toasts').replaceChildren();
      if (hadFocus) returnTo?.focus({ preventScroll: true });
    };
    const wait = milliseconds(action ? '--motion-timeout-toast-action' : '--motion-timeout-toast');
    const start = () => {
      clearTimeout(toastTimer);
      if (!box.contains(document.activeElement)) toastTimer = setTimeout(close, wait);
    };
    const box = el('div', { className: 'toast' }, el('p', { textContent: message }));
    if (action) box.append(el('button', { type: 'button', className: 'btn btn--ghost btn--sm', textContent: action.label, onclick: () => { close(); action.run(); } }));
    const dismiss = el('button', { type: 'button', className: 'btn btn--ghost btn--icon btn--sm', onclick: close }, icon('close'));
    dismiss.setAttribute('aria-label', 'Tutup pemberitahuan');
    box.append(dismiss);
    box.addEventListener('pointerenter', () => clearTimeout(toastTimer));
    box.addEventListener('pointerleave', start);
    box.addEventListener('focusin', (event) => {
      clearTimeout(toastTimer);
      if (event.relatedTarget && !box.contains(event.relatedTarget)) returnTo = event.relatedTarget;
    });
    box.addEventListener('focusout', () => setTimeout(() => { if (box.isConnected) start(); }));
    box.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
    $('#toasts').replaceChildren(box);
    if (action?.focus) $('button', box).focus({ preventScroll: true });
    start();
  };

  /* Menu: one popover, filled for the button that opens it. */
  const menu = $('#menu');
  let menuOwner;
  const openMenu = (owner, items) => {
    menu.replaceChildren(...items.map((item) => {
      if (item === '-') return el('hr');
      const button = el('button', { type: 'button', className: `focus-inset${item.danger ? ' danger' : ''}`, tabIndex: -1, onclick: () => { menu.hidePopover(); menuOwner.focus({ preventScroll: true }); item.run(); } }, icon(item.icon), item.label);
      button.setAttribute('role', 'menuitem');
      return button;
    }));
    menuOwner = owner;
    menu.showPopover();
    const from = owner.getBoundingClientRect();
    const size = menu.getBoundingClientRect();
    const below = from.bottom + size.height <= innerHeight;
    menu.style.left = `${Math.max(0, Math.min(from.right - size.width, innerWidth - size.width))}px`;
    menu.style.top = `${below ? from.bottom : Math.max(0, from.top - size.height)}px`;
    owner.setAttribute('aria-expanded', 'true');
    $('button', menu).focus();
  };
  menu?.addEventListener('toggle', (event) => {
    if (event.newState !== 'closed' || !menuOwner) return;
    menuOwner.setAttribute('aria-expanded', 'false');
    if (document.activeElement === document.body || menu.contains(document.activeElement)) menuOwner.focus();
  });
  menu?.addEventListener('keydown', (event) => {
    const buttons = $$('button', menu);
    const at = buttons.indexOf(document.activeElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (event.key === 'Tab') menu.hidePopover();
    if (next === undefined) return;
    event.preventDefault();
    buttons.at(next % buttons.length).focus();
  });
  addEventListener('scroll', () => { if (menu?.matches(':popover-open')) menu.hidePopover(); }, { passive: true });

  /* Dialogs: the browser handles Escape, the focus trap and returning focus.
     Safari does not focus a clicked button, so the opener takes focus first to get it back later. */
  const openDialog = (id, opener) => {
    opener.focus({ preventScroll: true });
    $(`#${id}`).showModal();
  };
  $$('[data-open]').forEach((button) => button.addEventListener('click', () => openDialog(button.dataset.open, button)));
  $$('dialog').forEach((dialog) => dialog.addEventListener('click', (event) => {
    if (event.target === dialog || event.target.closest('[data-close]')) dialog.close();
  }));

  /* Tabs */
  const tabs = $$('[role="tab"]');
  const selectTab = (tab) => {
    tabs.forEach((item) => {
      const selected = item === tab;
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
      $(`#${item.getAttribute('aria-controls')}`).hidden = !selected;
    });
    tab.focus();
  };
  tabs.forEach((tab, at) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (event) => {
      const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      selectTab(tabs.at(next % tabs.length));
    });
  });

  /* Tooltips close on Escape and come back on the next visit. */
  $$('.tip').forEach((tip) => {
    tip.addEventListener('keydown', (event) => { if (event.key === 'Escape') tip.dataset.dismissed = ''; });
    ['pointerleave', 'focusout'].forEach((type) => tip.addEventListener(type, () => delete tip.dataset.dismissed));
  });

  $$('.slider').forEach((slider) => {
    const paint = () => slider.style.setProperty('--fill', `${((slider.value - slider.min) / (slider.max - slider.min)) * 100}%`);
    slider.addEventListener('input', paint);
    slider.form?.addEventListener('reset', () => setTimeout(paint));
    paint();
  });

  window.UI = { $, $$, el, icon, token, milliseconds, toast, openMenu, openDialog };
})();
