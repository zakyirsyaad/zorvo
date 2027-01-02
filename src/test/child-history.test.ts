import { describe, expect, it } from "vitest";
import { continuedChildOf, hasAnswered, historyOf } from "../lib/child-history";
import { childWorkOf } from "../lib/child-chat";

const text = (kind: string, value: string, messageId: string) => ({ sessionUpdate: kind, messageId, content: { type: "text", text: value } });
/** What `acp_child_history` answers, in the shape OpenCode 2.7.0 replays and Zorvo words Qwen Code's file. */
const ASKED = text("user_message_chunk", "Read note.txt", "u1");
const CALL = { sessionUpdate: "tool_call", toolCallId: "c1", title: "read_file", kind: "read", status: "in_progress", locations: [{ path: "/w/note.txt" }], rawInput: { file_path: "/w/note.txt" } };
const RESULT = { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: [{ type: "content", content: { type: "text", text: "hello zorvo" } }] };
const ANSWER = text("agent_message_chunk", "hello zorvo", "a1");

describe("historyOf", () => {
  it("reads a subagent's run as its steps, the same way each time", () => {
    const history = historyOf([ASKED, CALL, RESULT, ANSWER])!;
    const work = childWorkOf(history, "kid");
    expect(work.parts.map((part) => part.kind)).toEqual(["asked", "tools", "text"]);
    expect(work.tools[0]).toMatchObject({ id: "c1", status: "completed", locations: ["/w/note.txt"] });
    expect(historyOf([ASKED, CALL, RESULT, ANSWER])).toEqual(history);
  });

  it("is null for an answer that is not a list", () => {
    expect(historyOf({})).toBeNull();
    expect(historyOf(null)).toBeNull();
  });
});

describe("hasAnswered", () => {
  it("is true only when the run ends in the subagent's own words", () => {
    expect(hasAnswered(historyOf([ASKED, CALL, RESULT, ANSWER])!)).toBe(true);
    for (const run of [[], [ASKED], [ASKED, CALL], [ASKED, CALL, RESULT], [ASKED, ANSWER, text("user_message_chunk", "And now?", "u2")]]) {
      expect(hasAnswered(historyOf(run)!)).toBe(false);
    }
    // A command still running in the background of the answer.
    expect(hasAnswered(historyOf([ASKED, CALL, ANSWER])!)).toBe(false);
  });
});

describe("continuedChildOf", () => {
  const call = (over: Record<string, unknown> = {}) => ({
    sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "in_progress", kind: "think", title: "subagent",
    rawInput: { agent: "explore", description: "Slow check", sessionID: "ses_kid", prompt: "reply" }, ...over,
  });

  it("finds the subagent a call continues", () => {
    expect(continuedChildOf(call())).toEqual({ childId: "ses_kid", title: "Slow check" });
  });

  it("finds none in a first launch, another tool, or anything else", () => {
    for (const update of [call({ rawInput: { agent: "explore", description: "New" } }), call({ title: "read" }), call({ rawInput: { sessionID: 7 } }), call({ rawInput: { sessionID: "../x" } }), null, "x"]) {
      expect(continuedChildOf(update)).toBeUndefined();
    }
  });
});
