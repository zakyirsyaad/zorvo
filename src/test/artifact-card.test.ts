import { describe, expect, it } from "vitest";
import { withArtifactCard, withCanvasCard, withVideoCard } from "../lib/artifact-card";
import { withOpenReply } from "../lib/acp-events";
import type { CanvasRead } from "../lib/canvas";
import type { ChatMessage } from "../types";

const KEY = "c-0123456789abcdef";
const canvas = (artboards: number, key = KEY): CanvasRead => ({
  entry: { key, folder: "/w/design", relative: "design", title: "Checkout", shownAt: 1, artboards },
  canvas: null,
  error: null,
  boards: [],
});
const page = (version: number) => ({
  artifact: { id: "a-0123456789abcdef", title: "Report", sourcePath: "/w/r.html", versions: [{ n: version, at: 1, bytes: 1 }] },
  version,
  isNewArtifact: version === 1,
  isNewVersion: true,
});

let next = 0;
const ctx = { sessionId: "s-1", now: 1, createId: (prefix: string) => `${prefix}-${++next}` };
const user = (id: string): ChatMessage => ({ id, role: "user", content: "Go", timestamp: 1 });
const says = (messages: ChatMessage[], text: string) =>
  withOpenReply(messages, ctx, (reply) => ({ ...reply, content: `${reply.content}${text}` }));
const cardsOf = (messages: ChatMessage[]) => messages.map((message) => message.artifactCard).filter((card) => card !== undefined);

describe("the cards of one turn", () => {
  it("keeps one card for a canvas shown after every artboard, with the newest count, and the reply whole", () => {
    let messages = [user("u-1")];
    for (let count = 1; count <= 12; count++) messages = withCanvasCard(says(messages, `Artboard ${count}. `), canvas(count), ctx);

    expect(cardsOf(messages)).toEqual([{ kind: "canvas", canvasKey: KEY, title: "Checkout", artboards: 12 }]);
    expect(messages).toHaveLength(2);
  });

  it("moves the card down to where the canvas was shown last, past an answered request", () => {
    const first = withCanvasCard(says([user("u-1")], "First. "), canvas(1), ctx).map((message) =>
      message.role === "agent"
        ? { ...message, actionCard: { id: "p-1", sessionId: "s-1", title: "Write", prompt: "", status: "approved" as const, timestamp: 1 } }
        : message,
    );

    const messages = withCanvasCard(says(first, "Second."), canvas(2), ctx);

    expect(messages.map((message) => message.artifactCard?.kind)).toEqual([undefined, undefined, "canvas"]);
    expect(messages[1].content).toBe("First. ");
  });

  it("keeps a card for each canvas and each video, and a row for each version of a page", () => {
    const video = { key: "v-0123456789abcdef", path: "/w/a.mp4", relative: "a.mp4", title: "Launch", shownAt: 1 };
    let messages = withCanvasCard([user("u-1")], canvas(1), ctx);
    messages = withVideoCard(messages, video, ctx);
    messages = withArtifactCard(messages, page(1), ctx);
    messages = withArtifactCard(messages, page(2), ctx);
    messages = withCanvasCard(messages, canvas(3, "c-ffffffffffffffff"), ctx);
    messages = withVideoCard(messages, video, ctx);

    expect(cardsOf(messages).map((card) => card.kind ?? `version ${(card as { version: number }).version}`)).toEqual([
      "canvas",
      "version 1",
      "version 2",
      "canvas",
      "video",
    ]);
  });

  it("leaves an earlier turn's card where it is", () => {
    const earlier = withCanvasCard([user("u-1")], canvas(1), ctx).map((message) => (message.role === "agent" ? { ...message, isComplete: true } : message));

    expect(cardsOf(withCanvasCard([...earlier, user("u-2")], canvas(2), ctx))).toMatchObject([{ artboards: 1 }, { artboards: 2 }]);
  });
});
