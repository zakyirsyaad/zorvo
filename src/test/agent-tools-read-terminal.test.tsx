import { describe, expect, it } from "vitest";
import { readFolderTerminal } from "../lib/terminal-read";
import type { WorkspaceTerminalTab } from "../hooks/useWorkspaceTerminals";

const tab = (id: string, folderPath: string, number: number, status: "live" | "exited" = "live"): WorkspaceTerminalTab => ({
  id,
  folderPath,
  number,
  shell: "zsh",
  status,
});

describe("readFolderTerminal", () => {
  it("returns a helpful message when no terminal is open in the folder", () => {
    const res = readFolderTerminal([], undefined, () => "", {});
    expect(res.ok).toBe(true);
    expect(res.text).toContain("No terminal is open in this folder");
  });

  it("reads the active tab by default, strips ANSI, lists other tabs, and redacts secrets", () => {
    const t1 = tab("shell-1", "/w/worktree-b", 1);
    const t2 = tab("shell-2", "/w/worktree-b", 2, "exited");
    const ghTok = "ghp_" + "Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2";
    const snapshots: Record<string, string> = {
      "shell-1": `\x1b[32m0x742d35Cc6634C0532925a3b844Bc454e4438f44e\x1b[0m\r\nTOKEN=${ghTok}\r\n`,
      "shell-2": "old output",
    };

    const res = readFolderTerminal([t1, t2], t1, (id) => snapshots[id] ?? "", {});
    expect(res.ok).toBe(true);
    expect(res.text).toContain("Terminal zsh (running)");
    expect(res.text).toContain("other tabs: zsh 2 (exited)");
    expect(res.text).toContain("1 secret redacted");
    expect(res.text).toContain("0x742d35Cc6634C0532925a3b844Bc454e4438f44e");
    expect(res.text).toContain("[redacted: GitHub token]");
    expect(res.text).not.toContain(ghTok);
  });

  it("matches an explicit terminal by label or id and rejects terminals outside the folder", () => {
    const t1 = tab("shell-1", "/w/worktree-b", 1);
    const t2 = tab("shell-2", "/w/worktree-b", 2);
    const snapshots: Record<string, string> = { "shell-1": "one", "shell-2": "two" };

    const byLabel = readFolderTerminal([t1, t2], t1, (id) => snapshots[id] ?? "", { terminal: "ZSH 2" });
    expect(byLabel.ok).toBe(true);
    expect(byLabel.text).toContain("two");

    const missing = readFolderTerminal([t1, t2], t1, (id) => snapshots[id] ?? "", { terminal: "shell-other-repo" });
    expect(missing.ok).toBe(false);
    expect(missing.text).toContain('No terminal named "shell-other-repo"');
    expect(missing.text).toContain("zsh 2 (shell-2)");
  });
});
