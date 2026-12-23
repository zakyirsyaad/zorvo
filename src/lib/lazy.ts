import { createElement, lazy, type ComponentType } from "react";

export type PreloadableComponent<P extends object> = ComponentType<P> & {
  preload: () => Promise<void>;
};

const registered = new Set<() => Promise<void>>();
/** One for each component whose import failed: it makes the next render ask for the import again. */
const renewals = new Set<() => void>();

/**
 * Wraps a dynamic `import()` so callers can preload a route or panel ahead of time
 * and render it synchronously once its chunk is loaded (avoiding Suspense flicker).
 */
export function lazyComponent<P extends object>(
  loader: () => Promise<ComponentType<P>>,
): PreloadableComponent<P> {
  let Resolved: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;

  const load = (): Promise<ComponentType<P>> => {
    if (Resolved) return Promise.resolve(Resolved);
    if (!pending) {
      pending = loader().then(
        (component) => {
          Resolved = component;
          return component;
        },
        (error) => {
          // Clear on failure so a later render or retry can try again.
          pending = null;
          renewals.add(renew);
          throw error;
        },
      );
    }
    return pending;
  };

  const makeLazy = () => lazy(() => load().then((component) => ({ default: component })));
  let Lazy = makeLazy();
  const renew = () => {
    Lazy = makeLazy();
  };
  const preload = (): Promise<void> => load().then(() => undefined);
  registered.add(preload);

  const Component = ((props: P) => {
    if (Resolved) return createElement(Resolved, props);
    return createElement(Lazy as unknown as ComponentType<P>, props);
  }) as PreloadableComponent<P>;

  Component.preload = preload;
  return Component;
}

/**
 * React.lazy keeps a failed import for good, so its component needs a new one to try again. For an error
 * boundary that caught something: any sooner, and a failing import would be asked for again without end.
 */
export function renewFailedLazy(): void {
  renewals.forEach((renew) => renew());
  renewals.clear();
}

/** Preloads every lazy component registered so far, including any nested ones they register when loaded. */
export async function preloadRegisteredLazy(): Promise<void> {
  const done = new Set<() => Promise<void>>();
  for (;;) {
    const next = [...registered].filter((fn) => !done.has(fn));
    if (next.length === 0) break;
    for (const fn of next) done.add(fn);
    await Promise.all(next.map((fn) => fn()));
  }
}
