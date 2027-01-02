import { describe, expect, it } from "vitest";
import { MAX_CHILD_CHATS, childWorkOf, withChildChat, withOpenCodeChild, withV2Child, type ChildChats } from "../lib/child-chat";
import type { ChatMessage } from "../types";

let ids = 0;
const ctx = { sessionId: "s-1", now: 1_000, createId: (prefix: string) => `${prefix}-${++ids}` };

/** One `opencode/session/child_update`, in the shape OpenCode 2.7.0 sends. */
const openCode = (body: Record<string, unknown>) => ({
  rootSessionId: "ses_root",
  childSessionId: "ses_kid",
  parentSessionId: "ses_root",
  depth: 1,
  title: "Read note",
  ...body,
});
const update = (body: Record<string, unknown>) => openCode({ type: "update", update: body });
const foldOpenCode = (payloads: unknown[]) => payloads.reduce<ChatMessage[]>((messages, raw) => withOpenCodeChild(messages, raw, ctx), []);
const foldV2 = (updates: unknown[]) => updates.reduce<ChatMessage[]>((messages, raw) => withV2Child(messages, raw, ctx), []);

const readRound = [
  openCode({ type: "status", status: "created" }),
  openCode({ type: "status", status: "running" }),
  update({ sessionUpdate: "agent_thought_chunk", messageId: "m:reasoning:0", content: { type: "text", text: "We need" } }),
  update({ sessionUpdate: "agent_thought_chunk", messageId: "m:reasoning:0", content: { type: "text", text: " the words." } }),
  update({ sessionUpdate: "tool_call", toolCallId: "ses_kid:call_1", title: "Read note: read", kind: "read", status: "pending", locations: [], rawInput: {} }),
  update({ sessionUpdate: "tool_call_update", toolCallId: "ses_kid:call_1", title: "Read note: read", kind: "read", status: "in_progress", locations: [{ path: "/w/note.txt" }], rawInput: { path: "/w/note.txt" } }),
  update({ sessionUpdate: "tool_call_update", toolCallId: "ses_kid:call_1", status: "completed", content: [{ type: "content", content: { type: "text", text: "1: hello zorvo" } }] }),
  update({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "hello" } }),
  update({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: " zorvo" } }),
];

describe("an OpenCode subagent's own chat", () => {
  it("keeps what it thought, did and wrote, in order", () => {
    const work = childWorkOf(foldOpenCode(readRound), "ses_kid");

    expect(work.thinking).toBe("We need the words.");
    expect(work.parts.map((part) => part.kind)).toEqual(["tools", "text"]);
    expect(work.parts[1]).toMatchObject({ text: "hello zorvo" });
    // The tool keeps its file and what it returned, and is not named after the subagent again.
    expect(work.tools).toHaveLength(1);
    expect(work.tools[0]).toMatchObject({ name: "read", status: "completed", locations: ["/w/note.txt"] });
    expect(JSON.stringify(work.tools[0].details)).toContain("hello zorvo");
  });

  it("keeps the text of a later round apart from the first round's", () => {
    const work = childWorkOf(
      foldOpenCode([
        ...readRound,
        openCode({ type: "status", status: "completed" }),
        openCode({ type: "status", status: "running" }),
        update({ sessionUpdate: "agent_message_chunk", messageId: "m3", content: { type: "text", text: "again" } }),
      ]),
      "ses_kid",
    );
    expect(work.parts.flatMap((part) => (part.kind === "text" ? [part.text] : []))).toEqual(["hello zorvo", "again"]);
  });

  it("changes nothing for a payload it cannot read", () => {
    const before = foldOpenCode(readRound);
    for (const raw of [null, "x", openCode({ type: "update" }), openCode({ type: "other" })]) {
      expect(withOpenCodeChild(before, raw, ctx)).toBe(before);
    }
  });
});

describe("an ACP v2 subagent's own chat", () => {
  const asked = {
    sessionUpdate: "session_message",
    messageId: "toolu_1",
    senderSessionId: "root",
    recipientSessionId: "kid",
    content: [{ type: "text", text: "Read note.txt and reply with its words." }],
  };
  const answered = {
    sessionUpdate: "session_message",
    messageId: "toolu_2",
    senderSessionId: "kid",
    recipientSessionId: "root",
    content: [{ type: "text", text: "hello zorvo" }],
  };

  it("shows what it was asked, its steps, and what it told the agent", () => {
    const work = childWorkOf(
      foldV2([
        { sessionUpdate: "state_update", state: "running" },
        asked,
        { sessionUpdate: "agent_message_chunk", messageId: "a1", content: { type: "text", text: "I'll read it." } },
        { sessionUpdate: "tool_call_update", toolCallId: "t1", title: "Read note.txt", kind: "read", status: "pending" },
        { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "1 hello zorvo" } }] },
        answered,
        { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
      ]),
      "kid",
    );

    expect(work.parts).toEqual([
      { kind: "asked", text: "Read note.txt and reply with its words." },
      { kind: "text", text: "I'll read it." },
      { kind: "tools", toolIds: ["t1"] },
      { kind: "text", text: "hello zorvo" },
    ]);
    expect(work.tools.map((tool) => [tool.id, tool.status])).toEqual([["t1", "completed"]]);
  });

  it("does not repeat an answer it also wrote as text", () => {
    const work = childWorkOf(
      foldV2([asked, { sessionUpdate: "agent_message_chunk", messageId: "a1", content: { type: "text", text: "hello zorvo\n" } }, answered]),
      "kid",
    );
    expect(work.parts.filter((part) => part.kind === "text")).toHaveLength(1);
  });
});

describe("the chats kept for a session", () => {
  const say = (text: string) => (messages: ChatMessage[]): ChatMessage[] => [...messages, { id: text, role: "agent", content: text, timestamp: 1 }];

  it("drops the one quiet the longest, never one that still reports", () => {
    let chats: ChildChats = withChildChat({}, "long-runner", say("start"));
    for (let index = 0; index < MAX_CHILD_CHATS - 1; index += 1) chats = withChildChat(chats, `kid-${index}`, say("done"));
    chats = withChildChat(chats, "long-runner", say("still here"));
    chats = withChildChat(chats, "newest", say("hi"));

    expect(Object.keys(chats)).toHaveLength(MAX_CHILD_CHATS);
    expect(chats["long-runner"]).toHaveLength(2);
    expect(chats["kid-0"]).toBeUndefined();
  });

  it("drops a finished one before one still at work, however long that one was quiet", () => {
    const finish = (messages: ChatMessage[]): ChatMessage[] => messages.map((message) => ({ ...message, isComplete: true }));
    let chats: ChildChats = withChildChat({}, "in-a-long-tool", say("start"));
    for (let index = 0; index < MAX_CHILD_CHATS; index += 1) {
      chats = withChildChat(withChildChat(chats, `kid-${index}`, say("done")), `kid-${index}`, finish);
    }
    expect(Object.keys(chats)).toHaveLength(MAX_CHILD_CHATS);
    expect(chats["in-a-long-tool"]).toHaveLength(1);
    expect(chats["kid-0"]).toBeUndefined();
  });

  it("reads a message whose sender is not known as the subagent's own", () => {
    const streamed: ChatMessage = { id: "s", role: "agent", content: "the answer", timestamp: 1, sessionMessage: { messageId: "s" } };
    expect(childWorkOf([streamed], "kid").parts).toEqual([{ kind: "text", text: "the answer" }]);
  });
});
