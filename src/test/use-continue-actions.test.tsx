import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useContinueActions, type ContinueActionsDeps } from "../hooks/useContinueActions";
import type { AgentProfile, Session } from "../types";

const agent = (id: string, name: string) => ({ id, name }) as AgentProfile;
const qwen = agent("qwen-code", "Qwen Code");
const claude = agent("claude-acp", "Claude Code");
const session = (over: Partial<Session> = {}) =>
  ({ id: "s-1", name: "Fix", profileId: "qwen-code", cwd: "/w", status: "running", createdAt: 1, ...over }) as Session;

function renderActions(over: Partial<ContinueActionsDeps> = {}) {
  const deps: ContinueActionsDeps = {
    activeSession: session(),
    agents: [qwen, claude],
    agentOptions: undefined,
    forkSession: vi.fn(() => Promise.resolve(true)),
    pick: vi.fn(),
    onNotice: vi.fn(),
    ...over,
  };
  const { result } = renderHook(() => useContinueActions(deps));
  return { result, deps };
}

describe("useContinueActions", () => {
  it("forks with the session's own agent when no agent is named", () => {
    const { result, deps } = renderActions();

    act(() => result.current.forkFromMessage("m-1"));

    expect(deps.forkSession).toHaveBeenCalledWith("m-1");
  });

  it("forks with the named agent and its remembered picks", () => {
    const { result, deps } = renderActions();

    act(() => result.current.forkFromMessage("m-1", "claude-acp"));

    expect(deps.forkSession).toHaveBeenCalledWith("m-1", expect.objectContaining({ agent: claude }));
  });

  it("a named agent that is gone forks nothing and says so", () => {
    const { result, deps } = renderActions();

    act(() => result.current.forkFromMessage("m-1", "codex-acp"));

    expect(deps.forkSession).not.toHaveBeenCalled();
    expect(deps.onNotice).toHaveBeenCalled();
  });

  it("picks the agent in the composer", () => {
    const { result, deps } = renderActions();

    act(() => result.current.pickSwitchAgent("claude-acp"));

    expect(deps.pick).toHaveBeenCalledWith("s-1", "claude-acp");
  });
});
