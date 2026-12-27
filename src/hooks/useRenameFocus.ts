import { useEffect, useRef } from 'react';

/**
 * Puts focus on what a rename field stood in for, once it is drawn again. Only after Return or Escape:
 * a click elsewhere, which ends a rename too, already put the focus where the user wants it.
 */
export function useRenameFocus<T extends HTMLElement>(isRenaming: boolean) {
  const targetRef = useRef<T>(null);
  const isEndedByKey = useRef(false);

  useEffect(() => {
    if (isRenaming || !isEndedByKey.current) return;
    isEndedByKey.current = false;
    targetRef.current?.focus();
  }, [isRenaming]);

  const noteEnd = (isByKey: boolean) => {
    isEndedByKey.current = isByKey;
  };
  return { targetRef, noteEnd };
}
