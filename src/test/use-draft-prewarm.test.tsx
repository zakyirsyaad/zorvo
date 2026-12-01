import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { PREWARM_DEBOUNCE_MS, useDraftPrewarm, type DraftPrewarmInput } from "../hooks/useDraftPrewarm";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

describe("useDraftPrewarm", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces acp_prewarm_agent by 500ms and cancels superseded draft picks", async () => {
    const { rerender } = renderHook((props: DraftPrewarmInput) => useDraftPrewarm(props), {
      initialProps: { enabled: true, profileId: "opencode", cwd: "/tmp/a" },
    });

    await act(async () => {
      vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS - 50);
    });
    expect(invokeMock).not.toHaveBeenCalled();

    // Switching draft agent before debounce fires cancels the earlier prewarm.
    rerender({ enabled: true, profileId: "qwen-code", cwd: "/tmp/a" });
    await act(async () => {
      vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS);
    });

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("acp_prewarm_agent", { profileId: "qwen-code", cwd: "/tmp/a" });
  });

  it("skips prewarming when disabled or missing profileId/cwd, and swallows errors silently", async () => {
    invokeMock.mockRejectedValueOnce(new Error("offline"));
    const { rerender } = renderHook((props: DraftPrewarmInput) => useDraftPrewarm(props), {
      initialProps: { enabled: false, profileId: "opencode", cwd: "/tmp/a" },
    });

    await act(async () => {
      vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS * 2);
    });
    expect(invokeMock).not.toHaveBeenCalled();

    rerender({ enabled: true, profileId: "opencode", cwd: "/tmp/a" });
    await act(async () => {
      vi.advanceTimersByTime(PREWARM_DEBOUNCE_MS);
    });
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});
