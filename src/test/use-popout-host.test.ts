import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ChatMessage, Session } from "../types";

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Listener>();
const emitted: { event: string; payload: unknown }[] = [];
/** Set by a test that decides when an event has reached the windows; otherwise each does at once. */
let landing: (() => Promise<void>) | undefined;

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    listeners.set(event, cb);
    return Promise.resolve(() => listeners.delete(event));
  },
  emit: (event: string, payload: unknown) => {
    emitted.push({ event, payload });
    return landing?.() ?? Promise.resolve();
  },
}));

import { usePopoutHost } from "../hooks/usePopoutHost";

const session = (id: string): Session => ({ id, name: id, profileId: "qwen", cwd: "/w", status: "running", createdAt: 1 });
const message = (id: string): ChatMessage => ({ id, role: "agent", content: id, timestamp: 1 });
const snapshotsFor = (sessionId: string) =>
  emitted.filter((e) => e.event === "session-snapshot" && (e.payload as { sessionId: string }).sessionId === sessionId);

describe("usePopoutHost", () => {
  beforeEach(() => {
    emitted.length = 0;
    listeners.clear();
    landing = undefined;
  });
  afterEach(() => vi.useRealTimers());

  it("sends a streaming session about ten times a second, and its last state once the stream stops", async () => {
    vi.useFakeTimers();
    const props = {
      sessions: [session("s-1")],
      transcripts: { "s-1": [message("a")] } as Record<string, ChatMessage[]>,
      ensureLoaded: () => {},
      onAction: () => {},
    };
    const { rerender } = renderHook((p: typeof props) => usePopoutHost(p), { initialProps: props });
    await act(async () => {});
    await act(async () => listeners.get("popout-ready")?.({ payload: { sessionId: "s-1" } }));
    const before = snapshotsFor("s-1").length;

    // A chunk every 20 ms for a second, as an agent streams.
    for (let chunk = 1; chunk <= 50; chunk += 1) {
      rerender({ ...props, transcripts: { "s-1": [{ ...message("a"), content: `chunk ${chunk}` }] } });
      await act(async () => void vi.advanceTimersByTime(20));
    }
    await act(async () => void vi.advanceTimersByTime(200));

    const sent = snapshotsFor("s-1").slice(before);
    expect(sent.length).toBeGreaterThanOrEqual(8);
    expect(sent.length).toBeLessThanOrEqual(12);
    expect((sent.at(-1)?.payload as { messages: ChatMessage[] }).messages[0].content).toBe("chunk 50");

    // Nothing changed since: nothing more goes out.
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(snapshotsFor("s-1")).toHaveLength(before + sent.length);
  });

  it("sends only the messages that changed, with the order of all of them, until a popout asks again", async () => {
    const history = Array.from({ length: 400 }, (_, index) => message(`m-${index}`));
    const props = {
      sessions: [session("s-1")],
      transcripts: { "s-1": history } as Record<string, ChatMessage[]>,
      ensureLoaded: () => {},
      onAction: () => {},
    };
    const { rerender } = renderHook((p: typeof props) => usePopoutHost(p), { initialProps: props });
    await act(async () => {});
    const ask = () => act(async () => listeners.get("popout-ready")?.({ payload: { sessionId: "s-1" } }));
    const last = () => snapshotsFor("s-1").at(-1)?.payload as { messages: ChatMessage[]; messageIds?: string[] };

    await ask();
    expect(last().messages).toHaveLength(400);
    expect(last().messageIds).toBeUndefined();

    const grown = { ...history[399], content: "one more word" };
    await act(async () => rerender({ ...props, transcripts: { "s-1": [...history.slice(0, 399), grown] } }));
    expect(last().messages).toEqual([grown]);
    expect(last().messageIds).toEqual(history.map((m) => m.id));

    await ask();
    expect(last().messages).toHaveLength(400);
    expect(last().messageIds).toBeUndefined();
  });

  it("holds a change back until the snapshot before it has arrived, so the small one cannot overtake it", async () => {
    const props = {
      sessions: [session("s-1")],
      transcripts: { "s-1": [message("a")] } as Record<string, ChatMessage[]>,
      ensureLoaded: () => {},
      onAction: () => {},
    };
    const { rerender } = renderHook((p: typeof props) => usePopoutHost(p), { initialProps: props });
    await act(async () => {});
    const arrivals: (() => void)[] = [];
    const refusals: (() => void)[] = [];
    landing = () =>
      new Promise((resolve, reject) => {
        arrivals.push(resolve);
        refusals.push(() => reject(new Error("refused")));
      });
    const change = (content: string) =>
      act(async () => rerender({ ...props, transcripts: { "s-1": [{ ...message("a"), content }] } }));
    const contents = () =>
      snapshotsFor("s-1").map((e) => (e.payload as { messages: ChatMessage[] }).messages[0].content);

    await act(async () => listeners.get("popout-ready")?.({ payload: { sessionId: "s-1" } }));
    await change("the last word");
    expect(contents()).toEqual(["a"]);

    // The popout asks again while the first answer is on its way: that answer waits for its turn too.
    await act(async () => listeners.get("popout-ready")?.({ payload: { sessionId: "s-1" } }));
    expect(contents()).toEqual(["a"]);

    await act(async () => arrivals[0]());
    expect(contents()).toEqual(["a", "the last word"]);

    // One that never arrives does not hold up the next.
    await act(async () => refusals[1]());
    expect(contents()).toEqual(["a", "the last word", "the last word"]);
  });

  it("sends a message that holds half an emoji, which the event bridge would refuse", async () => {
    const props = {
      sessions: [session("s-1")],
      transcripts: { "s-1": [{ ...message("a"), content: "cut \ud83d" }] } as Record<string, ChatMessage[]>,
      ensureLoaded: () => {},
      onAction: () => {},
    };
    renderHook(() => usePopoutHost(props));
    await act(async () => {});
    await act(async () => listeners.get("popout-ready")?.({ payload: { sessionId: "s-1" } }));
    expect((snapshotsFor("s-1").at(-1)?.payload as { messages: ChatMessage[] }).messages[0].content).toBe("cut \ufffd");
  });

  it("asks open popouts to call in once it listens and the saved sessions are in, as after a reload of its page", async () => {
    const props = {
      sessions: [] as Session[],
      transcripts: {} as Record<string, ChatMessage[]>,
      ensureLoaded: () => {},
      onAction: () => {},
      isLoaded: false,
    };
    const calls = () => emitted.filter((e) => e.event === "popout-host-ready");
    const { rerender } = renderHook((p: typeof props) => usePopoutHost(p), { initialProps: props });
    await act(async () => {});
    // Not yet: with no sessions read, every popout would hear that its session is gone.
    expect(calls()).toHaveLength(0);

    rerender({ ...props, sessions: [session("s-1")], isLoaded: true });
    await act(async () => {});
    expect(listeners.has("popout-ready")).toBe(true);
    expect(calls()).toHaveLength(1);
  });

  it("re-sends a popout's snapshot only when its own session changes, and stops once it closes", async () => {
    const sessions = [session("s-1"), session("s-2")];
    const props = {
      sessions,
      transcripts: { "s-1": [message("a")], "s-2": [message("b")] } as Record<string, ChatMessage[]>,
      ensureLoaded: () => {},
      onAction: () => {},
    };
    const { rerender } = renderHook((p: typeof props) => usePopoutHost(p), { initialProps: props });
    await act(async () => {});
    await act(async () => listeners.get("popout-ready")?.({ payload: { sessionId: "s-1" } }));
    const afterReady = snapshotsFor("s-1").length;

    // Another session streams: s-1's popout gets nothing new.
    await act(async () => rerender({ ...props, transcripts: { ...props.transcripts, "s-2": [message("b"), message("c")] } }));
    expect(snapshotsFor("s-1")).toHaveLength(afterReady);

    // Its own session changes: one new snapshot.
    const changed = { ...props.transcripts, "s-1": [message("a"), message("d")] };
    await act(async () => rerender({ ...props, transcripts: changed }));
    expect(snapshotsFor("s-1")).toHaveLength(afterReady + 1);

    // Closed: no more snapshots.
    act(() => listeners.get("popout-closed")?.({ payload: { sessionId: "s-1" } }));
    await act(async () => rerender({ ...props, transcripts: { ...changed, "s-1": [message("e")] } }));
    expect(snapshotsFor("s-1")).toHaveLength(afterReady + 1);
  });

  it("re-sends a popout's snapshot when its agent starts or stops working", async () => {
    let busy = false;
    const props = {
      sessions: [session("s-1")],
      transcripts: { "s-1": [message("a")] } as Record<string, ChatMessage[]>,
      ensureLoaded: () => {},
      onAction: () => {},
      statusOf: () => ({ isBusy: busy, isWaiting: false }),
    };
    const { rerender } = renderHook((p: typeof props) => usePopoutHost(p), { initialProps: props });
    await act(async () => {});
    await act(async () => listeners.get("popout-ready")?.({ payload: { sessionId: "s-1" } }));
    const before = snapshotsFor("s-1").length;

    busy = true;
    await act(async () => rerender({ ...props }));

    expect(snapshotsFor("s-1")).toHaveLength(before + 1);
    expect((snapshotsFor("s-1").at(-1)?.payload as { status: { isBusy: boolean } }).status.isBusy).toBe(true);
  });

  it("sends the removed agent's name and adds the agent when its popout asks, without passing the action on", async () => {
    const addAgent = vi.fn();
    const onAction = vi.fn();
    const props = {
      // A stopped session: a running one keeps its composer, with Stop.
      sessions: [{ ...session("s-1"), status: "terminated" as const }],
      transcripts: {} as Record<string, ChatMessage[]>,
      ensureLoaded: () => {},
      onAction,
      agentCatalog: {
        agents: [{ id: "qwen", name: "Qwen Code", source: "registry", detected: true }] as never,
        settings: { enabledAgents: [] },
        addAgent,
      },
    };
    renderHook(() => usePopoutHost(props));
    await act(async () => {});
    await act(async () => listeners.get("popout-ready")?.({ payload: { sessionId: "s-1" } }));
    expect((snapshotsFor("s-1").at(-1)?.payload as { removedAgentName: string }).removedAgentName).toBe("Qwen Code");

    act(() => listeners.get("popout-action")?.({ payload: { sessionId: "s-1", action: { kind: "add-agent" } } }));

    expect(addAgent).toHaveBeenCalledWith("qwen");
    expect(onAction).not.toHaveBeenCalled();
  });
});
