import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useTerminalDrawer } from "../hooks/useTerminalDrawer";

describe("useTerminalDrawer", () => {
  it("shares one start between a shell the Terminal tab began and the Run that follows it", async () => {
    let resolveOpen: (id: string) => void = () => {};
    const open = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveOpen = resolve;
        }),
    );
    const terminals = { tabsFor: () => [], open };
    const { result } = renderHook(() => useTerminalDrawer("/w/app", terminals));

    // Showing the tab starts a shell; Run asks for the same folder before it answers.
    const fromTab = result.current.startShell("/w/app");
    const fromRun = result.current.startShell("/w/app");
    expect(open).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveOpen("shell-1");
    });

    await expect(fromTab).resolves.toBe("shell-1");
    await expect(fromRun).resolves.toBe("shell-1");
    expect(result.current.startingFor).toBeNull();
  });

  it("starts a second shell once the first start has finished", async () => {
    const open = vi.fn(async () => "shell-1");
    const terminals = { tabsFor: () => [], open };
    const { result } = renderHook(() => useTerminalDrawer("/w/app", terminals));

    await act(async () => {
      await result.current.startShell("/w/app");
    });
    await act(async () => {
      await result.current.startShell("/w/app");
    });

    expect(open).toHaveBeenCalledTimes(2);
  });
});
