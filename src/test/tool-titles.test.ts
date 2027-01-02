import { describe, expect, it } from "vitest";
import { applyAcpUpdate, type AcpReducerContext } from "../lib/acp-events";
import { applyAcpV2Update } from "../lib/acp-v2-events";
import { outputText } from "../lib/tool-titles";
import { describeTools, toolRow } from "../lib/tool-summary";
import type { ToolExecution } from "../types";

const tool = (name: string, extra: Partial<ToolExecution> = {}): ToolExecution => ({ id: "t", name, status: "completed", ...extra });

describe("toolRow, per agent", () => {
  it.each([
    // Qwen Code puts the server and the whole JSON input in the title.
    [tool('wrap_up (zorvo MCP Server): {"recap":"Done"}', { kind: "other", providerToolName: "mcp__zorvo__wrap_up" })],
    // Claude Code.
    [tool("zorvo: wrap_up", { kind: "other", providerToolName: "mcp__zorvo__wrap_up" })],
    // Codex reports an MCP call as a command it did not run.
    [tool("mcp.zorvo.wrap_up", { kind: "execute" })],
    [tool("zorvo: wrap_up", { kind: "execute" })],
    // Antigravity.
    [tool("Run mcp_zorvo_wrap_up", { kind: "other" })],
    [tool("zorvo_wrap_up", { kind: "other" })],
    // A call that never got a title.
    [tool("Tool", { providerToolName: "mcp__zorvo__wrap_up" })],
  ])("names an MCP tool the same way: %o", (call) => {
    expect(toolRow(call)).toEqual({ verb: "Used", target: "zorvo: wrap_up" });
  });

  it("reads a command from the title when the agent sends no input (Antigravity)", () => {
    expect(toolRow(tool("git status --short", { kind: "execute" }))).toEqual({ verb: "Ran", target: "git status --short" });
  });

  it("leads with the command, not with the variables set before it (Codex)", () => {
    const command = 'export TMPDIR=/tmp/x\nexport PATH="$PWD/bin:$PATH"\npnpm test\necho done';
    expect(toolRow(tool("x", { kind: "execute", command })).target).toBe("pnpm test\necho done");
    expect(toolRow(tool("x", { kind: "execute", command: "export A=1" })).target).toBe("export A=1");
  });

  it.each(["export A=$(make token)", "export A=`make token`", "export B=1 | tee out", "set -e || touch x", "export C=1 & serve", "export D=<(make list)"])(
    "never leaves out a line that runs something: %s",
    (line) => {
      expect(toolRow(tool("x", { kind: "execute", command: `${line}\nls` })).target).toBe(`${line}\nls`);
    },
  );

  it("reads a very long name without stalling", () => {
    const started = performance.now();
    toolRow(tool("Tool", { providerToolName: `mcp__${"__".repeat(25_000)}\n` }));
    outputText(`${"`".repeat(25_000)}\n${"`".repeat(25_000)}x`);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("says what was searched, in place of the tool's name", () => {
    expect(toolRow(tool("Grep: 'parse' in src", { kind: "search" }))).toEqual({ verb: "Searched", target: "'parse' in src" });
    expect(toolRow(tool("Search for 'parse' in app.ts", { kind: "search" }))).toEqual({ verb: "Searched", target: "'parse' in app.ts" });
    expect(toolRow(tool('"app policy" on Web', { kind: "search" }))).toEqual({ verb: "Searched", target: '"app policy" on Web' });
    expect(toolRow(tool("glob", { kind: "search", subject: "**/*.ts", locations: ["/repo"] }))).toEqual({ verb: "Searched", target: "**/*.ts" });
    expect(toolRow(tool("glob", { kind: "search", locations: ["/repo"] }))).toEqual({ verb: "Searched", target: "/repo" });
  });

  it("names the page and the skill when the agent sends them (OpenCode)", () => {
    expect(toolRow(tool("webfetch", { kind: "fetch", subject: "https://example.com" }))).toEqual({ verb: "Fetched", target: "https://example.com" });
    expect(toolRow(tool("websearch", { kind: "other", subject: "tauri csp" }))).toEqual({ verb: "Searched", target: "tauri csp" });
    expect(toolRow(tool("skill", { kind: "other", subject: "antislop" }))).toEqual({ verb: "Loaded", target: "antislop" });
    expect(toolRow(tool('Skill: Use skill: "update-docs"', { kind: "read" }))).toEqual({ verb: "Loaded", target: "update-docs" });
    expect(toolRow(tool("Load skill: antislop:antislop", { kind: "other" }))).toEqual({ verb: "Loaded", target: "antislop:antislop" });
  });

  it.each([
    ["glob", "search", "Looked for files"],
    ["grep", "search", "Searched the code"],
    ["webfetch", "fetch", "Fetched a page"],
    ["websearch", "other", "Searched the web"],
    ["skill", "other", "Loaded a skill"],
    ["subagent", "think", "Started a subagent"],
    ["question", "other", "Asked you a question"],
    ["execute", "other", "Ran a script"],
    ["Shell", "execute", "Ran a command"],
    ["WriteFile", "edit", "Wrote a file"],
    ["ToolSearch: select:agent", "other", "Looked up tools"],
    ["AskUserQuestion: Ask user 1 question", "think", "Asked you a question"],
    ["TaskStop: Stop background task bg_1", "other", "Stopped a background task"],
    ["run_shell_command", "execute", "Ran a command"],
    // Claude Code's title before it knows the command, and Zorvo's own word for no title.
    ["Terminal", "execute", "Ran a command"],
    ["Tool", "execute", "Ran a command"],
  ])("turns the bare name %s into words", (name, kind, words) => {
    expect(toolRow(tool(name, { kind }))).toEqual({ verb: words });
  });

  it("names a tool an agent only says it ran (Antigravity), and one it never titled (Qwen Code)", () => {
    expect(toolRow(tool("Run update_steps", { kind: "other" }))).toEqual({ verb: "Used", target: "update_steps" });
    expect(toolRow(tool("Tool", { providerToolName: "write_file" }))).toEqual({ verb: "Wrote a file" });
  });

  it("does not take a title for a tool of a server when it is not one", () => {
    expect(toolRow(tool("Agent: review", { kind: "other" }))).toEqual({ verb: "Agent: review" });
    expect(toolRow(tool("constructor", { kind: "other" }))).toEqual({ verb: "constructor" });
  });
});

describe("describeTools", () => {
  it("counts an MCP call as a tool and a skill as neither a file nor a command", () => {
    expect(describeTools([tool("mcp.zorvo.browser", { kind: "execute" })])).toBe("Used a tool");
    expect(describeTools([tool('Skill: Use skill: "x"', { kind: "read" })])).toBe("Used a tool");
  });

  it("leaves the failures to the count beside it", () => {
    expect(describeTools([tool("x", { kind: "execute", command: "x", status: "failed" })])).toBe("Ran a command");
  });
});

describe("outputText", () => {
  it("takes off a fence around the whole output", () => {
    expect(outputText("```\n1\tconst a = 1;\n```")).toBe("1\tconst a = 1;");
    expect(outputText("```console\nok\n```\n")).toBe("ok");
  });

  it("leaves output that only holds a fence", () => {
    const text = "Intro\n```\ncode\n```";
    expect(outputText(text)).toBe(text);
    const two = "```\na\n```\ntext\n```\nb\n```";
    expect(outputText(two)).toBe(two);
  });
});

describe("a tool's subject", () => {
  const ctx = (): AcpReducerContext => ({ sessionId: "s", now: 1, createId: (p) => `${p}-1` });
  const start = { sessionUpdate: "tool_call", toolCallId: "t", title: "glob", kind: "search", status: "pending" };

  it("is kept from the input on ACP v1, and an update without one keeps it", () => {
    let messages = applyAcpUpdate([], { ...start, rawInput: {} }, ctx());
    messages = applyAcpUpdate(messages, { sessionUpdate: "tool_call_update", toolCallId: "t", rawInput: { pattern: "**/*.ts" } }, ctx());
    messages = applyAcpUpdate(messages, { sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed" }, ctx());
    expect(messages[0].tools?.[0].subject).toBe("**/*.ts");
  });

  it("is kept on ACP v2, cleared by a null input, and cut when it is long", () => {
    const update = (rawInput: unknown) => ({ sessionUpdate: "tool_call_update", toolCallId: "t", title: "webfetch", kind: "fetch", rawInput });
    let messages = applyAcpV2Update([], update({ url: `https://example.com/${"a".repeat(900)}` }), ctx());
    expect(messages[0].tools?.[0].subject?.length).toBe(300);
    messages = applyAcpV2Update(messages, update(null), ctx());
    expect(messages[0].tools?.[0].subject).toBeUndefined();
  });
});
