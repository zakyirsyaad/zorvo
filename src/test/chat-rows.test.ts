import { describe, expect, it } from "vitest";
import { chatRowsOf } from "../lib/chat-rows";
import type { ChatMessage, ToolExecution } from "../types";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

const user = (id: string): ChatMessage => ({ id, role: "user", content: "go", timestamp: 1 });
const run = (id: string, extra: Partial<ToolExecution> = {}): ToolExecution => ({
  id,
  name: `cmd ${id}`,
  kind: "execute",
  status: "completed",
  command: `cmd ${id}`,
  ...extra,
});
const toolReply = (id: string, tool: ToolExecution, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: "agent",
  content: "",
  timestamp: 2,
  tools: [tool],
  parts: [{ kind: "tools", toolIds: [tool.id] }],
  ...extra,
});
const textReply = (id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: "agent",
  content: text,
  timestamp: 2,
  parts: [{ kind: "text", text }],
  ...extra,
});
const terminal = (id: string, terminalId: string, output = "ok\n"): ChatMessage => ({
  id,
  role: "agent",
  content: "",
  timestamp: 2,
  isComplete: true,
  terminal: { terminalId, command: `cmd ${terminalId}`, output: b64(output), exitStatus: { exitCode: 0 } },
});

describe("chatRowsOf", () => {
  it("draws an ACP v2 turn as one reply with its commands in one group", () => {
    const rows = chatRowsOf([
      user("u"),
      textReply("a1", "Looking."),
      terminal("x1", "t1"),
      toolReply("a2", run("t1")),
      terminal("x2", "t2"),
      toolReply("a3", run("t2")),
      textReply("a4", "Done.", { isComplete: true, endedNormally: true, completedAt: 9 }),
    ]);

    expect(rows).toHaveLength(2);
    const reply = rows[1];
    expect(reply.message.parts).toEqual([
      { kind: "text", text: "Looking." },
      { kind: "tools", toolIds: ["t1", "t2"] },
      { kind: "text", text: "Done." },
    ]);
    expect(reply.message.content).toBe("Looking.\n\nDone.");
    // The newest message's id, so Fork, Copy and the next-step box reach the end of the turn.
    expect(reply.message.id).toBe("a4");
    expect(reply.message).toMatchObject({ isComplete: true, endedNormally: true, completedAt: 9, timestamp: 2 });
    expect(reply.messageIds).toEqual(["a1", "a2", "a3", "a4"]);
  });

  it("keeps a row's key while its turn grows, so what the user opened stays open", () => {
    const start = [user("u"), textReply("a1", "Looking.")];
    const before = chatRowsOf(start);
    const after = chatRowsOf([...start, toolReply("a2", run("t1"))]);
    expect(after[1].key).toBe(before[1].key);
  });

  it("puts a terminal's output in the tool that ran it, whichever came first", () => {
    for (const messages of [
      [user("u"), terminal("x1", "t1"), toolReply("a1", run("t1"))],
      [user("u"), toolReply("a1", run("t1")), terminal("x1", "t1")],
    ]) {
      const rows = chatRowsOf(messages);
      expect(rows).toHaveLength(2);
      expect(rows[1].message.tools?.[0].terminal).toMatchObject({ terminalId: "t1" });
    }
  });

  it("takes the command from the terminal when the tool call names none", () => {
    const bare = run("t1", { name: "Terminal", command: undefined });
    const rows = chatRowsOf([user("u"), terminal("x1", "t1"), toolReply("a1", bare)]);
    expect(rows[1].message.tools?.[0].command).toBe("cmd t1");
  });

  it("says the reasoning is done once something came after it", () => {
    const thought = (id: string): ChatMessage => ({ id, role: "agent", content: "", timestamp: 2, thinking: "Hm." });
    expect(chatRowsOf([user("u"), thought("a1"), toolReply("a2", run("t1"))])[1].isThoughtDone).toBe(true);
    expect(chatRowsOf([user("u"), thought("a1"), toolReply("a2", run("t1")), thought("a3")])[1].isThoughtDone).toBe(false);
    expect(chatRowsOf([user("u"), thought("a1")])[1].isThoughtDone).toBe(false);
  });

  it("does not take a terminal, which is complete from its start, for the end of the turn", () => {
    const rows = chatRowsOf([user("u"), textReply("a1", "One."), terminal("x1", "t1"), toolReply("a2", run("t1")), terminal("x2", "free"), textReply("a3", "Two.")]);
    expect(rows.map((row) => row.isContinued)).toEqual([false, false, true, true]);
    expect(rows[3].turnText).toBe("One.\n\nTwo.");
  });

  it("draws a terminal's new output in a reply that is otherwise unchanged", () => {
    const messages = [user("u"), textReply("a1", "One."), toolReply("a2", run("t1")), terminal("x1", "t1")];
    const before = chatRowsOf(messages)[1];
    const grown = { ...messages[3], terminal: { ...messages[3].terminal!, output: "bmV3" } };
    const after = chatRowsOf([...messages.slice(0, 3), grown])[1];
    expect(after.message).not.toBe(before.message);
    expect(after.message.tools?.[0].terminal?.output).toBe("bmV3");
  });

  it("keeps a terminal no tool names as a row of its own", () => {
    const rows = chatRowsOf([user("u"), toolReply("a1", run("t1")), terminal("x1", "other")]);
    expect(rows.map((row) => row.message.id)).toEqual(["u", "a1", "x1"]);
  });

  it("does not change the messages it is given", () => {
    const messages = [user("u"), terminal("x1", "t1"), toolReply("a1", run("t1"))];
    const copy = structuredClone(messages);
    chatRowsOf(messages);
    expect(messages).toEqual(copy);
  });

  it("ends a row at a card, and heads only the first row of the turn", () => {
    const card = { id: "c", sessionId: "s", title: "t", prompt: "p", status: "approved", timestamp: 2, requestId: 1, options: [] };
    const rows = chatRowsOf([
      user("u"),
      textReply("a1", "May I?", { actionCard: card as unknown as ChatMessage["actionCard"] }),
      textReply("a2", "Thanks."),
    ]);
    expect(rows.map((row) => [row.message.id, row.isContinued])).toEqual([["u", false], ["a1", false], ["a2", true]]);
  });

  it("goes on after a note without a second header", () => {
    const note: ChatMessage = { id: "n", role: "agent", content: "", timestamp: 2, isComplete: true, note: { key: "k", text: "Hook failed" } };
    const rows = chatRowsOf([user("u"), textReply("a1", "One."), note, textReply("a2", "Two.")]);
    expect(rows.map((row) => row.isContinued)).toEqual([false, false, true, true]);
  });

  it("gives the turn's actions and its whole text to its last reply", () => {
    const note = (id: string): ChatMessage => ({ id, role: "agent", content: "", timestamp: 2, isComplete: true, note: { key: id, text: "Hook failed" } });
    const rows = chatRowsOf([user("u"), textReply("a1", "One."), note("n1"), textReply("a2", "Two.", { isComplete: true }), note("n2")]);
    expect(rows.map((row) => row.isFollowed)).toEqual([false, true, false, false, false]);
    expect(rows[3].turnText).toBe("One.\n\nTwo.");
    // A reply that is its whole turn needs no second copy of its text.
    expect(chatRowsOf([user("u"), textReply("a1", "One.")])[1].turnText).toBeUndefined();
  });

  it("heads a reply again after your message, and after a turn that ended", () => {
    const rows = chatRowsOf([
      user("u1"),
      textReply("a1", "One.", { isComplete: true }),
      textReply("b1", "The build finished."),
      user("u2"),
      textReply("a2", "Two."),
    ]);
    expect(rows.every((row) => !row.isContinued)).toBe(true);
    expect(rows.map((row) => row.message.id)).toEqual(["u1", "a1", "b1", "u2", "a2"]);
  });

  it("joins reasoning and shows the newest plan", () => {
    const plan = (content: string) => [{ content, status: "pending" as const }];
    const [, reply] = chatRowsOf([
      user("u"),
      textReply("a1", "One.", { thinking: "First.", plan: plan("old") }),
      textReply("a2", "Two.", { thinking: "Second.", plan: plan("new") }),
      textReply("a3", "Three."),
    ]);
    expect(reply.message.thinking).toBe("First.\n\nSecond.");
    expect(reply.message.plan).toEqual(plan("new"));
  });

  it("says which part each folded message starts at, so a jump lands on it", () => {
    const [, reply] = chatRowsOf([user("u"), textReply("a1", "One."), toolReply("a2", run("t1")), toolReply("a3", run("t2")), textReply("a4", "Two.")]);
    expect(reply.partMessageIds).toEqual([["a1"], ["a2", "a3"], ["a4"]]);
  });

  it("gives the same row objects while their messages did not change, so memoized rows are not drawn again", () => {
    const messages = [user("u"), terminal("x1", "t1"), toolReply("a1", run("t1")), textReply("a2", "Done.", { isComplete: true }), user("u2"), textReply("b1", "N")];
    const before = chatRowsOf(messages);
    const after = chatRowsOf([...messages.slice(0, -1), textReply("b1", "New")]);
    expect(after[1].message).toBe(before[1].message);
    expect(after[1].partMessageIds).toBe(before[1].partMessageIds);
    // A message with nothing to fold is drawn as it is.
    expect(after[3].message.content).toBe("New");
  });

  it("keeps the tools whose terminal did not print when another one does", () => {
    const messages = [user("u"), terminal("x1", "t1"), toolReply("a1", run("t1")), terminal("x2", "t2", "a"), toolReply("a2", run("t2"))];
    const before = chatRowsOf(messages);
    const changed = [...messages];
    changed[3] = terminal("x2", "t2", "ab");
    const after = chatRowsOf(changed);
    expect(after[1].message.tools?.[0]).toBe(before[1].message.tools?.[0]);
    expect(after[1].message.tools?.[1]).not.toBe(before[1].message.tools?.[1]);
  });
});
