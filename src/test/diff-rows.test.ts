import { describe, it, expect } from "vitest";
import { countChanges, diffDetail, diffRows } from "../lib/diff-rows";

const lines = (n: number, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n";

const rowsOf = (...args: Parameters<typeof diffRows>) => diffRows(...args) ?? [];

describe("diffRows", () => {
  it("marks removed and added lines and keeps short unchanged runs", () => {
    const rows = rowsOf("a\nb\nc\n", "a\nB\nc\n");

    expect(rows.map((r) => `${r.kind}:${r.text}`)).toEqual(["context:a", "removed:b", "added:B", "context:c"]);
    expect(countChanges(rows)).toEqual({ added: 1, removed: 1 });
  });

  it("folds long unchanged runs, keeping three lines of context next to each change", () => {
    const before = lines(20);
    const after = before.replace("line 10\n", "line ten\n");

    const rows = rowsOf(before, after);

    expect(rows.map((r) => r.kind)).toEqual([
      "skipped", "context", "context", "context", "removed", "added", "context", "context", "context", "skipped",
    ]);
    expect(rows[0].text).toBe("6 unchanged lines");
    expect(rows[rows.length - 1].text).toBe("7 unchanged lines");
  });

  it("shows every line of a new file as added", () => {
    expect(countChanges(rowsOf(null, "x\ny\n"))).toEqual({ added: 2, removed: 0 });
  });

  it("keeps every row of a large new file for the renderer to bound", () => {
    const rows = rowsOf(null, lines(5000));

    expect(rows).toHaveLength(5000);
    expect(countChanges(rows)).toEqual({ added: 5000, removed: 0 });
  });
});

describe("diffDetail", () => {
  it("names a file rewritten from top to bottom without its lines, which would take seconds to work out", () => {
    expect(diffDetail("/repo/lock.json", lines(2500, "old"), lines(2500, "new"))).toEqual({
      kind: "changed",
      path: "/repo/lock.json",
    });
  });

  it("keeps the rows of a small edit in a large file, and of a short file written over with a long one", () => {
    const before = lines(5000);

    expect(diffDetail("/repo/a.ts", before, before.replace("line 10\n", "line ten\n"))).toMatchObject({ kind: "diff" });
    expect(diffDetail("/repo/b.ts", "todo\n", lines(5000))).toMatchObject({ kind: "diff", isNewFile: false });
    expect(diffDetail("/repo/c.ts", lines(5000), "")).toMatchObject({ kind: "diff" });
    expect(diffDetail("/repo/d.ts", null, lines(5000))).toMatchObject({ kind: "diff", isNewFile: true });
  });

  it("keeps the rows of an ordinary rewrite", () => {
    expect(diffDetail("/repo/a.ts", lines(1_000, "old"), lines(1_000, "new"))).toMatchObject({ kind: "diff" });
  });
});
