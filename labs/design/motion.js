/* What moves while the visitor scrolls: each part arrives once. Load it last.
   Only this file hides parts, so without it everything stays visible. */
(() => {
  const { $$, arrivals } = window.Site;
  const GROUPS = ['main .lead', 'main .tile', 'main .lines li', 'main .card', 'main .edge', 'main .facts > div', 'main .night', 'main [data-reveal]'];
  const seen = new WeakSet();
  /* Parts under data-free are moved by the page itself. */
  const isFree = (part) => part.closest('[data-free]') !== null;

  const show = (part) => {
    if (part.classList.contains('is-in')) return;
    part.classList.add('is-in');
    watcher.unobserve(part);
    arrivals.get(part)?.();
  };
  /* Parts that a jump skips past show when the visitor scrolls back up to them. */
  const watcher = new IntersectionObserver((entries) => entries.forEach((entry) => {
    if (entry.isIntersecting) show(entry.target);
  }), { rootMargin: '0% 0% -10% 0%' });

  /* Parts of one row follow each other; anything else arrives at once. */
  const orderInRow = (part) => [...part.parentElement.children]
    .filter((sibling) => sibling.tagName === part.tagName && sibling.classList[0] === part.classList[0])
    .indexOf(part);

  /* Runs once for the page. Call Site.reveal() again after adding sections. */
  const reveal = () => {
    const parts = [...new Set([...GROUPS.flatMap((group) => $$(group)), ...arrivals.keys()])].filter((part) => part.isConnected && !seen.has(part) && !isFree(part));
    parts.forEach((part) => {
      seen.add(part);
      if (part.closest('.hero') || part.getBoundingClientRect().top <= innerHeight) {
        if (arrivals.has(part)) show(part);
        return;
      }
      if (part.matches('.tile, .card, li')) part.style.setProperty('--i', orderInRow(part));
      part.classList.add('waits');
      watcher.observe(part);
    });
  };
  document.addEventListener('focusin', (event) => {
    for (let node = event.target.closest('.waits'); node; node = node.parentElement?.closest('.waits')) show(node);
  });

  window.Site.reveal = reveal;
  reveal();
})();
