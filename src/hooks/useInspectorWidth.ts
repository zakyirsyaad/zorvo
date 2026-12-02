import { useCallback, useEffect, useRef, useState } from "react";
import { BROWSER_MAX_WIDTH, clampInspectorWidth, INSPECTOR_WIDTH } from "../lib/inspector";

/**
 * Kept in the webview's storage rather than state.json: it is this device's
 * preference, and losing it only brings the initial width back. The Browser tab
 * keeps its own, since a page wants far more room than a list of changes.
 */
const KINDS = {
  inspector: { key: "zorvo.inspectorWidth", max: INSPECTOR_WIDTH.max, initial: INSPECTOR_WIDTH.initial },
  browser: { key: "zorvo.browserWidth", max: BROWSER_MAX_WIDTH, initial: INSPECTOR_WIDTH.wide },
} as const;

const SAVE_THROTTLE_MS = 200;

type WidthKind = keyof typeof KINDS;

function readWidth(kind: WidthKind): number {
  const { key, max, initial } = KINDS[kind];
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? initial : clampInspectorWidth(Number(stored), max, initial);
  } catch {
    return initial;
  }
}

function writeWidth(key: string, px: number): void {
  try {
    localStorage.setItem(key, String(px));
  } catch {
    // Storage blocked: the width still applies for this run.
  }
}

/** The inspector's width, or the Browser tab's, remembered between runs; every value is clamped to its bounds. */
export function useInspectorWidth(kind: WidthKind = "inspector"): [width: number, setWidth: (px: number) => void] {
  const [width, setStoredWidth] = useState(() => readWidth(kind));
  const pendingRef = useRef<{ key: string; px: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      if (pendingRef.current) {
        writeWidth(pendingRef.current.key, pendingRef.current.px);
        pendingRef.current = null;
      }
    };
  }, []);

  const setWidth = useCallback(
    (px: number) => {
      const { key, max, initial } = KINDS[kind];
      const next = clampInspectorWidth(px, max, initial);
      setStoredWidth(next);
      // Persist single updates immediately; coalesce rapid drag updates with a trailing flush.
      if (timerRef.current === null) {
        writeWidth(key, next);
        pendingRef.current = null;
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (pendingRef.current) {
            writeWidth(pendingRef.current.key, pendingRef.current.px);
            pendingRef.current = null;
          }
        }, SAVE_THROTTLE_MS);
      } else {
        pendingRef.current = { key, px: next };
      }
    },
    [kind],
  );
  return [width, setWidth];
}
