import { afterEach, describe, expect, it, vi } from "vitest";
import { saveAppState, saveTranscript } from "../lib/persistence";
import { wellFormed } from "../lib/well-formed";
import type { ChatMessage, PersistedState } from "../types";

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };

/** What the backend is sent, as text: JSON writes half an emoji as an escape, which serde_json refuses. */
async function sentBy(save: () => Promise<unknown>): Promise<string> {
  const internals = (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
  const spy = vi.spyOn(internals, "invoke").mockResolvedValue(undefined);
  await save();
  return JSON.stringify(spy.mock.calls[0][1]);
}

const HALF = "\ud83d";
const LONE_ESCAPE = /\\ud[89a-f]/;

describe("half an emoji in what is saved", () => {
  afterEach(() => vi.restoreAllMocks());

  it("never reaches state.json, where it would stop every session from being saved", async () => {
    const state = {
      version: 2,
      sessions: [{ id: "s-1", name: `Codex: Port ${HALF}…`, profileId: "codex-acp", cwd: "/w", status: "idle", createdAt: 1 }],
      recentFolders: [],
      settings: {},
      agentOptions: { [`odd${HALF}`]: {} },
    } as unknown as PersistedState;

    const sent = await sentBy(() => saveAppState(state));

    expect(sent).not.toMatch(LONE_ESCAPE);
    expect(sent).toContain("Codex: Port \ufffd…");
  });

  it("never reaches a transcript, at either end of a cut and at any depth", async () => {
    const messages = [
      { id: "m-1", role: "user", content: "fine 🎉", timestamp: 1 },
      {
        id: "m-2",
        role: "agent",
        content: `cut ${HALF}`,
        timestamp: 2,
        tools: [{ id: "t-1", name: "ls", status: "completed", details: [{ kind: "text", text: "\ude00 tail" }] }],
      },
    ] as unknown as ChatMessage[];

    const sent = await sentBy(() => saveTranscript("s-1", messages));

    expect(sent).not.toMatch(LONE_ESCAPE);
    expect(sent).toContain("fine 🎉");
    expect(sent).toContain("cut \ufffd");
    expect(sent).toContain("\ufffd tail");
  });

  it("gives back the same value when nothing is cut, and leaves the untouched parts of one that is", () => {
    const whole = [{ id: "m-1", content: "fine 🎉", count: Number.NaN, none: undefined }];
    expect(wellFormed(whole)).toBe(whole);

    const mixed = [whole[0], { ...whole[0], content: HALF }];
    expect(wellFormed(mixed)[0]).toBe(whole[0]);
    expect(mixed[1].content).toBe(HALF);
  });
});
