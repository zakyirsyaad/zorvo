import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MotionViewer } from "../components/artifacts/MotionViewer";
import { fakeTauriInvoke } from "./setup";

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Set<Listener>>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => {
    const group = listeners.get(event) ?? new Set<Listener>();
    group.add(cb);
    listeners.set(event, group);
    return Promise.resolve(() => group.delete(cb));
  },
  emit: () => Promise.resolve(),
}));

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
const internals = () => (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;

const KEY = "m-0123456789abcdef";
const JOB = "r-0123456789abcdef";
const NEXT_JOB = "r-fedcba9876543210";

let spy: ReturnType<typeof vi.spyOn>;
let isWideUpToDate = true;
const callsTo = (cmd: string) => spy.mock.calls.filter(([name]: unknown[]) => name === cmd);

beforeEach(() => {
  listeners.clear();
  isWideUpToDate = true;
  spy = vi.spyOn(internals(), "invoke").mockImplementation((cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "media_url_for_render") return Promise.resolve(`zorvo-media://localhost/${callsTo(cmd).length}`);
    if (cmd !== "motion_read") return fakeTauriInvoke(cmd, args);
    return Promise.resolve({
      entry: { key: KEY, folder: "/w/promo", relative: "promo", title: "Promo", shownAt: 5, duration: 15, formats: ["wide", "tall"] },
      title: "Promo",
      duration: 15,
      fps: 60,
      poster: 5,
      tracks: 0,
      formats: [
        { id: "wide", width: 1920, height: 1080, hasRender: true, isUpToDate: isWideUpToDate },
        { id: "tall", width: 1080, height: 1920, hasRender: true, isUpToDate: true },
      ],
      // As the backend answers: only jobs that wait or render.
      jobs: [],
      error: null,
      warnings: [],
    });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function show(turnsEnded = 0) {
  const props = { sessionId: "s-1", motionKey: KEY, title: "Promo", onView: vi.fn(), isExpanded: false, onToggleExpanded: vi.fn(), onError: vi.fn() };
  const view = render(<MotionViewer {...props} turnsEnded={turnsEnded} />);
  return { endTurn: (n: number) => view.rerender(<MotionViewer {...props} turnsEnded={n} />) };
}

/** A render's event, and the read it leads to. */
async function renderEvent(overrides: Record<string, unknown>) {
  await act(async () => {
    const payload = { job: JOB, sessionId: "s-1", key: KEY, state: "rendering", formats: [], error: null, saved: 0, byUser: true, ...overrides };
    for (const listener of listeners.get("motion-render") ?? []) listener({ payload });
  });
}
const format = (id: string, isWritten: boolean) => ({ id, frame: isWritten ? 900 : 0, total: 900, file: isWritten ? `out/${id}.mp4` : null });
const statusLine = () => screen.getByRole("status").textContent;

describe("how a render ended", () => {
  it("keeps saying that it failed, and why", async () => {
    show();
    await screen.findByRole("radio", { name: "wide" });
    await renderEvent({ formats: [format("wide", false)] });
    expect(statusLine()).toBe("Rendering wide · 0%");

    await renderEvent({ state: "failed", formats: [format("wide", false)], error: "Zorvo could not write the video." });

    await waitFor(() => expect(callsTo("motion_read")).toHaveLength(2));
    expect(statusLine()).toBe("Render failed: Zorvo could not write the video.");
  });

  it("keeps saying what was saved until the next render starts", async () => {
    show();
    await screen.findByRole("radio", { name: "wide" });
    await renderEvent({ state: "done", formats: [format("wide", true), format("tall", true)], saved: 2 });
    await waitFor(() => expect(callsTo("motion_read")).toHaveLength(2));
    expect(statusLine()).toBe("Saved 2 videos");

    await renderEvent({ job: NEXT_JOB, state: "queued", formats: [format("wide", false)] });
    expect(statusLine()).toBe("Waiting to render");
  });
});

describe("the rendered video on screen", () => {
  const watchWide = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Play the wide video" }));
    await waitFor(() => expect(callsTo("media_url_for_render")).toHaveLength(1));
  };

  it("plays on while another format renders and when it is done", async () => {
    show();
    await watchWide();
    await renderEvent({ formats: [format("tall", false)] });
    await renderEvent({ state: "done", formats: [format("tall", true)] });
    await waitFor(() => expect(callsTo("motion_read")).toHaveLength(2));
    await renderEvent({ job: NEXT_JOB, formats: [format("tall", false)] });
    expect(callsTo("media_url_for_render")).toHaveLength(1);
  });

  it("plays on when the agent changes the folder", async () => {
    const { endTurn } = show();
    await watchWide();
    isWideUpToDate = false;
    endTurn(1);
    expect(await screen.findByText("Out of date")).toBeTruthy();
    expect(callsTo("media_url_for_render")).toHaveLength(1);
  });

  it("is loaded again, once, when a new render of it is written", async () => {
    show();
    await watchWide();
    await renderEvent({ formats: [format("wide", false), format("tall", false)] });
    expect(callsTo("media_url_for_render")).toHaveLength(1);
    await renderEvent({ formats: [format("wide", true), format("tall", false)] });
    expect(callsTo("media_url_for_render")).toHaveLength(2);
    await renderEvent({ state: "done", formats: [format("wide", true), format("tall", true)] });
    await waitFor(() => expect(callsTo("motion_read")).toHaveLength(2));
    expect(callsTo("media_url_for_render")).toHaveLength(2);

    await renderEvent({ job: NEXT_JOB, state: "done", formats: [format("wide", true)] });
    await waitFor(() => expect(callsTo("media_url_for_render")).toHaveLength(3));
  });
});
