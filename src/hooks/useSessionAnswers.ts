import { useMemo } from "react";
import type { Session } from "../types";

type IsTrue = (sessionId: string) => boolean;

/**
 * Asks each yes-or-no question about every session once, and gives back questions with the same
 * answers whose identity changes only when an answer does. App renders for every streamed chunk
 * and writes these inline; what they answer changes a few times a turn.
 */
export function useSessionAnswers<Name extends string>(
  sessions: readonly Session[],
  questions: Readonly<Record<Name, IsTrue>>,
): Readonly<Record<Name, IsTrue>> {
  const names = Object.keys(questions) as Name[];
  // Text, so two renders with the same answers compare equal.
  const answers = JSON.stringify(
    names.map((name) => [name, sessions.filter((session) => questions[name](session.id)).map((session) => session.id)]),
  );
  return useMemo(() => {
    const yes = JSON.parse(answers) as [Name, string[]][];
    return Object.fromEntries(
      yes.map(([name, ids]) => {
        const known = new Set(ids);
        return [name, (sessionId: string) => known.has(sessionId)];
      }),
    ) as Record<Name, IsTrue>;
  }, [answers]);
}
