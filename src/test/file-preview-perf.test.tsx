import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { DelimitedTable } from "../components/files/DelimitedTable";
import { FileViewer } from "../components/files/FileViewer";

let text = "";
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => Promise.resolve(cmd === "read_workspace_file" ? { kind: "text", text, size: text.length } : undefined),
}));

const noop = () => {};
// New callbacks on every render, as the window passes them.
const viewer = (relativePath: string) => (
  <FileViewer rootPath="/w" relativePath={relativePath} version={0} onBack={() => noop()} onInsertPath={() => noop()} />
);

describe("A file preview while an agent streams", () => {
  let created: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    created = vi.spyOn(JSON, "stringify");
  });
  afterEach(() => vi.restoreAllMocks());

  it("draws no JSON leaf again when the file did not change", async () => {
    text = '{"a":"one","b":"two","c":"three"}';
    const { rerender } = await act(async () => render(viewer("data.json")));
    expect(screen.getByText('"three"')).toBeDefined();
    // Each string leaf is written out with JSON.stringify when it is drawn.
    const leaves = () => created.mock.calls.filter((call: unknown[]) => ["one", "two", "three"].includes(call[0] as string)).length;
    expect(leaves()).toBeGreaterThan(0);
    created.mockClear();

    await act(async () => rerender(viewer("data.json")));

    expect(leaves()).toBe(0);
  });

  it("draws no table row again when the rows did not change", () => {
    const row = ["Ana", "12"];
    const drawn = vi.spyOn(row, "map");
    const rows = [["name", "total"], row];
    const { rerender } = render(<DelimitedTable rows={rows} />);
    expect(drawn).toHaveBeenCalled();
    drawn.mockClear();

    rerender(<DelimitedTable rows={rows} />);

    expect(drawn).not.toHaveBeenCalled();
  });
});
