import "@testing-library/jest-dom/vitest";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { lazyComponent, preloadRegisteredLazy } from "../lib/lazy";

afterEach(() => vi.restoreAllMocks());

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

  it("asks for a failed import again when its error boundary draws it again, and only then", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const loader = vi.fn(async (): Promise<() => React.JSX.Element> => {
      if (loader.mock.calls.length < 3) throw new Error("chunk failed");
      return () => <div>recovered</div>;
    });
    const LazyPanel = lazyComponent(loader);
    const tryAgain = async () => {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      });
    };

    await act(async () => {
      render(
        <ErrorBoundary fallback={(retry) => <button onClick={retry}>Try again</button>}>
          <Suspense fallback={<div>loading</div>}>
            <LazyPanel />
          </Suspense>
        </ErrorBoundary>,
      );
    });
    expect(loader).toHaveBeenCalledTimes(1);

    await tryAgain();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();

    await tryAgain();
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
