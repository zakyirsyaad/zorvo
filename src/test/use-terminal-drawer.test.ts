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
    // The shared entry is kept one tick past the settle, then the next start is a new shell.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      await result.current.startShell("/w/app");
    });

    expect(open).toHaveBeenCalledTimes(2);
  });

  it("reports a failed start as null instead of raising, and clears the starting state", async () => {
    const open = vi.fn(async () => {
      throw new Error("could not open");
    });
    const terminals = { tabsFor: () => [], open };
    const { result } = renderHook(() => useTerminalDrawer("/w/app", terminals));

    await expect(result.current.startShell("/w/app")).resolves.toBeNull();
    expect(result.current.startingFor).toBeNull();
  });
});
