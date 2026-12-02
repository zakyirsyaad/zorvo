import "@testing-library/jest-dom/vitest";
import { Suspense } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { lazyComponent, preloadRegisteredLazy } from "../lib/lazy";

describe("lazyComponent", () => {
  it("suspends until loaded when not preloaded, then renders synchronously on subsequent mounts", async () => {
    let resolveLoad!: (comp: () => React.JSX.Element) => void;
    const loader = vi.fn(
      () =>
        new Promise<() => React.JSX.Element>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const LazyPanel = lazyComponent(loader);

    const { unmount } = render(
      <Suspense fallback={<div>loading</div>}>
        <LazyPanel />
      </Suspense>,
    );
    expect(screen.getByText("loading")).toBeInTheDocument();

    await act(async () => {
      resolveLoad(() => <div>loaded panel</div>);
      await Promise.resolve();
    });
    expect(screen.getByText("loaded panel")).toBeInTheDocument();
    unmount();

    // Second mount renders synchronously with no Suspense fallback.
    render(
      <Suspense fallback={<div>loading</div>}>
        <LazyPanel />
      </Suspense>,
    );
    expect(screen.getByText("loaded panel")).toBeInTheDocument();
    expect(screen.queryByText("loading")).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("renders synchronously without fallback after preload() completes", async () => {
    const LazyPanel = lazyComponent(async () => ({ text }: { text: string }) => <div>{text}</div>);
    await LazyPanel.preload();

    render(
      <Suspense fallback={<div>loading</div>}>
        <LazyPanel text="ready instantly" />
      </Suspense>,
    );
    expect(screen.getByText("ready instantly")).toBeInTheDocument();
    expect(screen.queryByText("loading")).toBeNull();
  });

  it("clears failed loads so a later preload retry succeeds", async () => {
    let attempts = 0;
    const LazyPanel = lazyComponent(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("chunk failed");
      return () => <div>recovered</div>;
    });

    await expect(LazyPanel.preload()).rejects.toThrow("chunk failed");
    await LazyPanel.preload();

    render(<LazyPanel />);
    expect(screen.getByText("recovered")).toBeInTheDocument();
  });

  it("preloadRegisteredLazy loads nested lazy components registered during load", async () => {
    let nestedLoaded = false;
    lazyComponent(async () => {
      lazyComponent(async () => {
        nestedLoaded = true;
        return () => <div>inner</div>;
      });
      return () => <div>outer</div>;
    });

    await preloadRegisteredLazy();
    expect(nestedLoaded).toBe(true);
  });
});
