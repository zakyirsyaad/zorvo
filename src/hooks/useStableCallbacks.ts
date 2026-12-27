import { useMemo } from "react";
import { useLatest } from "./useLatest";

type Callbacks = Record<string, ((...args: never[]) => unknown) | undefined>;

/**
 * The same callbacks with identities that never change, each running its latest version, so a
 * memoized component can take them from a parent that writes them inline. One that is absent stays
 * absent: components hide what they were given no callback for.
 */
export function useStableCallbacks<T extends Callbacks>(callbacks: T): T {
  const latest = useLatest(callbacks);
  const given = Object.keys(callbacks)
    .filter((name) => callbacks[name])
    .join(" ");
  return useMemo(() => {
    const names = given === "" ? [] : given.split(" ");
    return Object.fromEntries(
      names.map((name) => [name, (...args: never[]) => latest.current[name]?.(...args)]),
    ) as T;
  }, [given, latest]);
}
