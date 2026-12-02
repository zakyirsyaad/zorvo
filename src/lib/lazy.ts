import { createElement, lazy, type ComponentType } from "react";

export type PreloadableComponent<P extends object> = ComponentType<P> & {
  preload: () => Promise<void>;
};

const registered = new Set<() => Promise<void>>();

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
          throw error;
        },
      );
    }
    return pending;
  };

  const Lazy = lazy(() => load().then((component) => ({ default: component })));
  const preload = (): Promise<void> => load().then(() => undefined);
  registered.add(preload);

  const Component = ((props: P) => {
    if (Resolved) return createElement(Resolved, props);
    return createElement(Lazy as unknown as ComponentType<P>, props);
  }) as PreloadableComponent<P>;

  Component.preload = preload;
  return Component;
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
