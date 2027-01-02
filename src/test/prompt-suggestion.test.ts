import { describe, expect, it } from "vitest";
import type { NextStepView } from "../components/chat/NextStepBox";
import { cleanSuggestion, composerSuggestion, suggestionOfUpdate } from "../lib/prompt-suggestion";
import type { ChatMessage, NextStep } from "../types";

const text = (value: string) => ({ type: "text", text: value });
const suggests = (...prompts: unknown[][]) => ({
  sessionUpdate: "prompt_suggestions_update",
  suggestions: prompts.map((prompt) => ({ prompt })),
});

describe("cleanSuggestion", () => {
  it("makes one line of it", () => {
    expect(cleanSuggestion("  run the tests\n  and fix\twhat fails ")).toBe("run the tests and fix what fails");
  });

  it("refuses what is not text, is empty, or is too long", () => {
    for (const raw of [undefined, null, 3, "", " \n ", "a".repeat(201)]) expect(cleanSuggestion(raw)).toBeUndefined();
    expect(cleanSuggestion("a".repeat(200))).toBe("a".repeat(200));
    // Counted as the backend counts it, or a wrap_up it accepted would lose its suggestion here.
    expect(cleanSuggestion("🦀".repeat(200))).toBe("🦀".repeat(200));
  });

  it("refuses a hidden or reordering character, since the user must see what Tab accepts", () => {
    for (const hidden of ["\u202E", "\u200B", "\u0007", "\u2066"]) expect(cleanSuggestion(`run${hidden} it`)).toBeUndefined();
  });
});

describe("suggestionOfUpdate", () => {
  it("is undefined for any other update", () => {
    for (const update of [null, "x", {}, { sessionUpdate: "usage_update" }]) expect(suggestionOfUpdate(update)).toBeUndefined();
  });

  it("takes the most likely one", () => {
    expect(suggestionOfUpdate(suggests([text("run the tests")], [text("commit it")]))).toBe("run the tests");
    expect(suggestionOfUpdate(suggests([text("run "), text("the tests")]))).toBe("run the tests");
  });

  it("skips one the prompt cannot hold as text", () => {
    const link = { type: "resource_link", uri: "file:///a.ts", name: "a.ts" };
    expect(suggestionOfUpdate(suggests([text("look at "), link], [text("commit it")]))).toBe("commit it");
  });

  it("is null when the agent withdraws its list or sends one that cannot be read", () => {
    expect(suggestionOfUpdate(suggests())).toBeNull();
    expect(suggestionOfUpdate({ sessionUpdate: "prompt_suggestions_update" })).toBeNull();
    expect(suggestionOfUpdate({ sessionUpdate: "prompt_suggestions_update", suggestions: [null, { prompt: "x" }] })).toBeNull();
  });
});

describe("composerSuggestion", () => {
  const reply = (nextStep?: NextStep): ChatMessage => ({
    id: "m-2",
    role: "agent",
    content: "Done.",
    timestamp: 2,
    endedNormally: true,
    ...(nextStep ? { nextStep } : {}),
  });
  const view = (over: Partial<NextStepView> = {}): NextStepView => ({
    messageId: "m-2",
    facts: {},
    turnChanged: false,
    isSending: false,
    onPress: () => {},
    ...over,
  });
  const user: ChatMessage = { id: "m-1", role: "user", content: "fix it", timestamp: 1 };

  it("prefers the agent's own prediction to its wrap_up", () => {
    const messages = [user, reply({ recap: "Fixed.", suggestion: "add a test" })];
    expect(composerSuggestion({ sessionId: "s-1", view: view(), messages, native: "run the tests" })?.text).toBe("run the tests");
    expect(composerSuggestion({ sessionId: "s-1", view: view(), messages, native: undefined })?.text).toBe("add a test");
  });

  it("has none while no turn has just ended, or without a source", () => {
    expect(composerSuggestion({ sessionId: "s-1", view: null, messages: [user, reply()], native: "run the tests" })).toBeUndefined();
    expect(composerSuggestion({ sessionId: "s-1", view: view(), messages: [user, reply({ recap: "Fixed." })], native: undefined })).toBeUndefined();
  });

  it("does not say what a button of the next-step box already says", () => {
    const messages = [user, reply({ recap: "Fixed.", replies: ["Not yet"], suggestion: "add a test" })];
    const facts = { changes: { files: 1, added: 2, removed: 0 } };
    const at = (native: string) => composerSuggestion({ sessionId: "s-1", view: view({ facts, turnChanged: true }), messages, native })?.text;
    expect(at("commit")).toBe("add a test");
    expect(at("Commit the changes you made")).toBe("add a test");
    expect(at("not yet.")).toBe("add a test");
    expect(at("commit and push")).toBe("commit and push");
  });

  it("has one key per turn, so a dismissed one can come back after the next", () => {
    const key = (id: string) =>
      composerSuggestion({ sessionId: "s-1", view: view({ messageId: id }), messages: [{ ...reply(), id }], native: "run the tests" })?.key;
    expect(key("m-2")).toBe(key("m-2"));
    expect(key("m-2")).not.toBe(key("m-4"));
  });

  it("drops a saved suggestion that holds a hidden character", () => {
    const messages = [user, reply({ recap: "Fixed.", suggestion: "run\u202E it" })];
    expect(composerSuggestion({ sessionId: "s-1", view: view(), messages, native: undefined })).toBeUndefined();
  });

  it("has its own key in a fork, whose messages keep their source's ids", () => {
    const keyIn = (sessionId: string) =>
      composerSuggestion({ sessionId, view: view(), messages: [user, reply()], native: "run the tests" })?.key;
    expect(keyIn("s-1")).toBe(keyIn("s-1"));
    expect(keyIn("s-2")).not.toBe(keyIn("s-1"));
  });
});
