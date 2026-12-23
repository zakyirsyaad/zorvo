import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const quoted = vi.hoisted(() => vi.fn());
vi.mock("../lib/review-comments", async (original) => {
  const actual = await original<typeof import("../lib/review-comments")>();
  return {
    ...actual,
    // Every row of the grid words its name with this, so its calls count the rows drawn.
    quoteOf: (text: string) => {
      quoted(text);
      return actual.quoteOf(text);
    },
  };
});

import { DiffView } from "../components/changes/DiffView";
import { useReviewComments } from "../hooks/useReviewComments";
import type { FileStat } from "../lib/diff-stats";
import type { ReviewComment } from "../types";

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
const internals = () => (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;

const ROWS = 60;
const DIFF = `@@ -0,0 +1,${ROWS} @@\n${Array.from({ length: ROWS }, (_, i) => `+line ${i + 1}`).join("\n")}\n`;
const STAT: FileStat = { path: "a.ts", oldPath: null, kind: "modified", added: ROWS, removed: 0, isBinary: false, fingerprint: "f" };

function Harness() {
  const [chunks, setChunks] = useState(0);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const review = useReviewComments("s-1", comments, (_id, change) => setComments(change));
  return (
    <>
      <button type="button" onClick={() => setChunks(chunks + 1)}>
        chunk
      </button>
      <DiffView
        rootPath="/w"
        version={1}
        isExpanded
        onClose={() => {}}
        onError={() => {}}
        review={review}
        addReview={{ inMessage: new Set(), blockedReason: undefined, add: () => {} }}
      />
    </>
  );
}

describe("DiffRows while an agent streams", () => {
  afterEach(() => vi.restoreAllMocks());

  async function open() {
    vi.spyOn(internals(), "invoke").mockImplementation((cmd) => {
      if (cmd === "session_diff_targets") return Promise.resolve({ base: null, root: "/w", prefix: "" });
      if (cmd === "session_diff_stats") return Promise.resolve([STAT]);
      if (cmd === "session_file_diff") return Promise.resolve(DIFF);
      return Promise.resolve(undefined);
    });
    await act(async () => {
      render(<Harness />);
    });
    await screen.findByText("line 60");
  }

  it("draws no row again when the window redraws and the diff did not change", async () => {
    await open();
    quoted.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "chunk" }));

    expect(quoted).not.toHaveBeenCalled();
  });

  it("still opens a comment box from a line number after a redraw", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "chunk" }));

    fireEvent.click(screen.getByText("7", { selector: "[aria-hidden]" }));

    expect(screen.getByRole("textbox", { name: "Comment on line 7" })).toBeDefined();
  });
});
