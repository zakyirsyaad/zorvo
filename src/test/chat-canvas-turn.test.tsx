import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ChatCanvas } from "../components/ChatCanvas";
import type { ChatMessage } from "../types";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

const LONG_COMMAND = "export CI=1\npnpm vitest run src/test/chat-rows.test.ts";

/** What Claude Code and Codex send over ACP v2 for two commands between two sentences. */
function turn(): ChatMessage[] {
  const command = (id: string, text: string, output: string, exitCode: number): ChatMessage[] => [
    {
      id: `x-${id}`,
      role: "agent",
      content: "",
      timestamp: 2,
      isComplete: true,
      terminal: { terminalId: id, command: text, output: b64(output), exitStatus: { exitCode } },
    },
    {
      id: `a-${id}`,
      role: "agent",
      content: "",
      timestamp: 2,
      tools: [{ id, name: text, kind: "execute", status: exitCode === 0 ? "completed" : "failed", command: text }],
      parts: [{ kind: "tools", toolIds: [id] }],
    },
  ];
  return [
    { id: "u", role: "user", content: "Run the tests", timestamp: 1 },
    { id: "a-1", role: "agent", content: "Running them.", timestamp: 2, parts: [{ kind: "text", text: "Running them." }] },
    ...command("t1", LONG_COMMAND, "12 passed\n", 0),
    ...command("t2", "pnpm lint", "1 problem\n", 1),
    { id: "a-2", role: "agent", content: "One problem.", timestamp: 3, isComplete: true, endedNormally: true, parts: [{ kind: "text", text: "One problem." }] },
  ];
}

describe("an ACP v2 turn in the chat", () => {
  it("has one header and one group, and shows no command twice", () => {
    const { container } = render(<ChatCanvas messages={turn()} agentName="Codex" />);
    expect(container.querySelectorAll("[data-message-header]")).toHaveLength(1);
    expect(screen.queryByRole("region", { name: /^Terminal/ })).toBeNull();
    const summary = screen.getByRole("button", { name: /^Ran 2 commands/ });
    // Said once, in red, not in the words too.
    expect(summary.textContent).toBe("Ran 2 commands1 failed");
  });

  it("opens a command to all of it, its output and how it ended", () => {
    render(<ChatCanvas messages={turn()} agentName="Codex" />);
    fireEvent.click(screen.getByRole("button", { name: /^Ran 2 commands/ }));
    const first = screen.getByRole("button", { name: /pnpm vitest run/ });
    expect(first.textContent).not.toContain("export CI=1");
    fireEvent.click(first);
    expect(screen.getByLabelText("Command")).toHaveTextContent("export CI=1");
    expect(screen.getByLabelText("Output")).toHaveTextContent("12 passed");
    expect(screen.queryByText("Exit 0")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /pnpm lint/ }));
    expect(screen.getByText("Exit 1")).toBeInTheDocument();
    // A short command is whole in its row, so it is not written again.
    expect(screen.getAllByLabelText("Command")).toHaveLength(1);
  });

  it("shows the end of a long output, where the error is, and keeps a fence the command printed", () => {
    const lines = ["```", ...Array.from({ length: 500 }, (_, i) => `line ${i}`), "```"].join("\n");
    const messages = turn();
    messages[2] = { ...messages[2], terminal: { ...messages[2].terminal!, output: b64(lines) } };
    render(<ChatCanvas messages={messages} agentName="Codex" />);
    fireEvent.click(screen.getByRole("button", { name: /^Ran 2 commands/ }));
    fireEvent.click(screen.getByRole("button", { name: /pnpm vitest run/ }));
    const output = screen.getByLabelText("Output").textContent ?? "";
    expect(output.endsWith("line 499\n```")).toBe(true);
    expect(output).not.toContain("line 1\n");
    fireEvent.click(screen.getByRole("button", { name: "Show all 502 lines" }));
    expect(screen.getByLabelText("Output").textContent).toContain("line 1\n");
  });

  it("shows the characters that hide or reorder a command, in its row and its tooltip", () => {
    const messages: ChatMessage[] = [
      { id: "u", role: "user", content: "go", timestamp: 1 },
      { id: "a", role: "agent", content: "", timestamp: 2, isComplete: true, tools: [{ id: "t", name: "x", kind: "execute", command: "ls \u202Etxt.sh", status: "completed" }] },
    ];
    render(<ChatCanvas messages={messages} agentName="Codex" />);
    fireEvent.click(screen.getByRole("button", { name: /^Ran a command/ }));
    expect(screen.getByText("ls \\u202Etxt.sh")).toHaveAttribute("title", "ls \\u202Etxt.sh");
  });

  it("opens a command that does not fit its row even when it printed nothing", () => {
    const long = `git log ${"--stat ".repeat(20)}`.trim();
    const messages: ChatMessage[] = [
      { id: "u", role: "user", content: "go", timestamp: 1 },
      // Antigravity puts the command in the title.
      { id: "a", role: "agent", content: "", timestamp: 2, isComplete: true, tools: [{ id: "t", name: long, kind: "execute", status: "completed" }] },
    ];
    render(<ChatCanvas messages={messages} agentName="Antigravity" />);
    fireEvent.click(screen.getByRole("button", { name: /^Ran a command/ }));
    fireEvent.click(screen.getByRole("button", { name: /git log/ }));
    expect(screen.getByLabelText("Command")).toHaveTextContent(long);
  });

  it("forks and copies from the end of the turn", () => {
    const onForkBranch = vi.fn();
    render(<ChatCanvas messages={turn()} agentName="Codex" onForkBranch={onForkBranch} />);
    fireEvent.click(screen.getByRole("button", { name: "Fork from here" }));
    expect(onForkBranch).toHaveBeenCalledWith("a-2");
  });

  it("copies the whole turn when a card or a note stands in the middle of it", () => {
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const [first, ...rest] = turn().slice(1);
    const note: ChatMessage = { id: "n", role: "agent", content: "", timestamp: 2, isComplete: true, note: { key: "k", text: "Hook failed" } };
    render(<ChatCanvas messages={[turn()[0], first, note, ...rest]} agentName="Codex" />);
    const copies = screen.getAllByRole("button", { name: "Copy message" });
    // Yours and the agent's.
    expect(copies).toHaveLength(2);
    fireEvent.click(copies[1]);
    expect(writeText).toHaveBeenCalledWith("Running them.\n\nOne problem.");
    vi.unstubAllGlobals();
  });

  it("jumps to the part of the reply a folded message became", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(<ChatCanvas messages={turn()} agentName="Codex" jumpTo={{ messageId: "a-t2", nonce: 1 }} />);
    expect(scrollIntoView).toHaveBeenCalled();
    const target = scrollIntoView.mock.contexts[0] as HTMLElement;
    expect(within(target).getByRole("button", { name: /^Ran 2 commands/ })).toBeInTheDocument();
    expect(target).toHaveFocus();
    expect(target.dataset.jumped).toBe("true");
    expect(target.className).toContain("data-[jumped]:outline");
  });

  it("keeps a message between sessions to one line until it is opened", () => {
    const messages: ChatMessage[] = [
      ...turn().slice(0, 2),
      {
        id: "sm",
        role: "agent",
        content: "Review the parser.\n\nRead every file first.",
        timestamp: 2,
        isComplete: true,
        sessionMessage: { messageId: "m", recipientSessionId: "child" },
      },
    ];
    render(<ChatCanvas messages={messages} agentName="Codex" />);
    const note = screen.getByRole("note", { name: "Message to another session" });
    const details = note.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")).toHaveTextContent("Message to another session Review the parser.");
  });
});
