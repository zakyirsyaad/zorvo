import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useAgentProbe } from "../hooks/useAgentProbe";
import { fakeProfiles } from "./fixtures/agents";
import type { AgentProfile } from "../types";

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };

function tauriInternals(): TauriInternals {
  return (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
}

const agent = (id: string) => fakeProfiles.find((a) => a.id === id) as AgentProfile;
const QWEN = agent("qwen-code");
const CWD = "/Users/test/developer/zorvo";

const PROBED = {
  modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
  configOptions: [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "fast",
      options: [{ value: "fast", name: "Fast" }],
    },
  ],
  commands: [{ name: "review", description: "Review the changes" }],
  signInChecked: true,
  canListSessions: true,
};

function probeCalls(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter(([cmd]) => cmd === "acp_probe_agent");
}

function deps(overrides: { agent?: AgentProfile | undefined; cwd?: string; isKnown?: (id: string) => boolean } = {}) {
  return {
    agent: QWEN as AgentProfile | undefined,
    cwd: CWD as string | undefined,
    isKnown: (_id: string) => false,
    onProbed: vi.fn(),
    onAuthRequired: vi.fn(),
    ...overrides,
  };
}

describe("useAgentProbe", () => {
  afterEach(() => vi.restoreAllMocks());

  it("asks an ACP agent what it offers and remembers its modes, models and commands", async () => {
    const spy = vi.spyOn(tauriInternals(), "invoke").mockResolvedValue(structuredClone(PROBED));
    const props = deps();

    const { result } = renderHook(() => useAgentProbe(props));

    await waitFor(() => expect(props.onProbed).toHaveBeenCalledTimes(1));
    expect(probeCalls(spy)[0][1]).toEqual({ profileId: "qwen-code", cwd: CWD, needsOptions: true });
    const [profileId, options, facts] = props.onProbed.mock.calls[0];
    expect(facts).toEqual({ signInChecked: true, canListSessions: true, missingEnv: [] });
    expect(profileId).toBe("qwen-code");
    expect(options.modes?.currentModeId).toBe("default");
    expect(options.configOptions[0].id).toBe("model");
    expect(options.commands).toEqual([{ name: "review", description: "Review the changes" }]);
    // The probe clears its pending mark in a finally after onProbed; wait for that render.
    await waitFor(() => expect(result.current.isProbing("qwen-code")).toBe(false));
  });

  it("learns the models an agent reports, and none from one that does not", async () => {
    const models = { currentModelId: "auto", availableModels: [{ modelId: "auto", name: "Auto" }] };
    vi.spyOn(tauriInternals(), "invoke").mockResolvedValue({ ...structuredClone(PROBED), models });
    const props = deps();
    renderHook(() => useAgentProbe(props));
    await waitFor(() => expect(props.onProbed).toHaveBeenCalledTimes(1));
    expect(props.onProbed.mock.calls[0][1].models).toEqual({
      currentModelId: "auto",
      availableModels: [{ modelId: "auto", name: "Auto", description: undefined }],
    });

    vi.spyOn(tauriInternals(), "invoke").mockResolvedValue(structuredClone(PROBED));
    const plain = deps({ agent: { ...QWEN, id: "other" } as AgentProfile });
    renderHook(() => useAgentProbe(plain));
    await waitFor(() => expect(plain.onProbed).toHaveBeenCalledTimes(1));
    expect(plain.onProbed.mock.calls[0][1].models).toBeNull();
  });

  it("reports no session list when the probe answer does not say the agent has one", async () => {
    const answer: Record<string, unknown> = { ...structuredClone(PROBED) };
    delete answer.canListSessions;
    vi.spyOn(tauriInternals(), "invoke").mockResolvedValue(answer);
    const props = deps();

    renderHook(() => useAgentProbe(props));

    await waitFor(() => expect(props.onProbed).toHaveBeenCalledTimes(1));
    const [, , facts] = props.onProbed.mock.calls[0];
    expect(facts).toEqual({ signInChecked: true, canListSessions: false, missingEnv: [] });
  });

  it("reads the key variables the agent is missing, and only plain names", async () => {
    const answer = { ...structuredClone(PROBED), signInChecked: false, missingEnv: ["Z_AI_API_KEY", "bad name; rm", 7, "_OK1"] };
    vi.spyOn(tauriInternals(), "invoke").mockResolvedValue(answer);
    const props = deps();

    renderHook(() => useAgentProbe(props));

    await waitFor(() => expect(props.onProbed).toHaveBeenCalledTimes(1));
    const [, , facts] = props.onProbed.mock.calls[0];
    expect(facts).toEqual({ signInChecked: false, canListSessions: true, missingEnv: ["Z_AI_API_KEY", "_OK1"] });
  });

  it("says which agent it is asking while it waits", async () => {
    let answer: (value: unknown) => void = () => {};
    vi.spyOn(tauriInternals(), "invoke").mockImplementation(() => new Promise((resolve) => (answer = resolve)));

    const { result } = renderHook(() => useAgentProbe(deps()));

    await waitFor(() => expect(result.current.isProbing("qwen-code")).toBe(true));
    answer(structuredClone(PROBED));
    await waitFor(() => expect(result.current.isProbing("qwen-code")).toBe(false));
  });

  it("asks the user to sign in before the first message when the agent needs it", async () => {
    const methods = [{ id: "browser", name: "Sign in with a browser" }];
    vi.spyOn(tauriInternals(), "invoke").mockRejectedValue(`ACP_AUTH_REQUIRED:${JSON.stringify(methods)}`);
    const props = deps();

    renderHook(() => useAgentProbe(props));

    await waitFor(() => expect(props.onAuthRequired).toHaveBeenCalledTimes(1));
    expect(props.onAuthRequired.mock.calls[0]).toEqual([
      "qwen-code",
      CWD,
      [{ id: "browser", name: "Sign in with a browser", kind: "agent" }],
    ]);
    expect(props.onProbed).not.toHaveBeenCalled();
  });

  it("leaves other failures to the first message, which reports them", async () => {
    vi.spyOn(tauriInternals(), "invoke").mockRejectedValue("npx: command not found");
    const props = deps();

    const { result } = renderHook(() => useAgentProbe(props));

    await waitFor(() => expect(result.current.isProbing("qwen-code")).toBe(false));
    expect(props.onAuthRequired).not.toHaveBeenCalled();
    expect(props.onProbed).not.toHaveBeenCalled();
  });

  it("asks each agent once, however often it is picked again", async () => {
    const spy = vi.spyOn(tauriInternals(), "invoke").mockResolvedValue(structuredClone(PROBED));
    const props = deps();
    const { rerender } = renderHook((p) => useAgentProbe(p), { initialProps: props });
    await waitFor(() => expect(props.onProbed).toHaveBeenCalledTimes(1));

    rerender({ ...props, agent: undefined });
    rerender({ ...props, agent: QWEN });

    expect(probeCalls(spy)).toHaveLength(1);
  });

  it("does not ask when no agent is picked, or before a folder is chosen", async () => {
    const spy = vi.spyOn(tauriInternals(), "invoke").mockResolvedValue(structuredClone(PROBED));

    renderHook(() => useAgentProbe(deps({ agent: undefined })));
    renderHook(() => useAgentProbe(deps({ cwd: undefined })));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(probeCalls(spy)).toHaveLength(0);
  });

  it("asks again once the user signed in, to show what the agent offers", async () => {
    const methods = [{ id: "browser", name: "Sign in with a browser" }];
    const spy = vi
      .spyOn(tauriInternals(), "invoke")
      .mockRejectedValueOnce(`ACP_AUTH_REQUIRED:${JSON.stringify(methods)}`)
      .mockResolvedValue(structuredClone(PROBED));
    const props = deps();
    const { result } = renderHook(() => useAgentProbe(props));
    await waitFor(() => expect(props.onAuthRequired).toHaveBeenCalledTimes(1));

    await act(async () => result.current.reprobe("qwen-code"));

    await waitFor(() => expect(props.onProbed).toHaveBeenCalledTimes(1));
    expect(probeCalls(spy)).toHaveLength(2);
  });

  it("asks once more when a new check was asked for while one ran, whose answer may be from before the sign-in", async () => {
    const answers: Array<{ resolve: (value: unknown) => void; reject: (reason: unknown) => void }> = [];
    const spy = vi
      .spyOn(tauriInternals(), "invoke")
      .mockImplementation(() => new Promise((resolve, reject) => answers.push({ resolve, reject })));
    const props = deps();
    const { result } = renderHook(() => useAgentProbe(props));
    await waitFor(() => expect(answers).toHaveLength(1));

    await act(async () => {
      result.current.reprobe("qwen-code");
      result.current.reprobe("qwen-code");
    });
    expect(probeCalls(spy)).toHaveLength(1);
    await act(async () => answers[0].reject(`ACP_AUTH_REQUIRED:${JSON.stringify([{ id: "b", name: "Browser" }])}`));

    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1].resolve(structuredClone(PROBED)));
    expect(props.onProbed).toHaveBeenCalledTimes(1);
    expect(probeCalls(spy)).toHaveLength(2);
    expect(result.current.isProbing("qwen-code")).toBe(false);
  });

  it("keeps saying an agent is being asked while another agent's answer comes first", async () => {
    const answers = new Map<string, (value: unknown) => void>();
    vi.spyOn(tauriInternals(), "invoke").mockImplementation(
      (_cmd, args) => new Promise((resolve) => answers.set(String(args?.profileId), resolve)),
    );
    const OTHER_ACP = { ...QWEN, id: "codex-acp", name: "Codex" };
    const props = deps();
    const { result, rerender } = renderHook((p) => useAgentProbe(p), { initialProps: props });
    await waitFor(() => expect(answers.has("qwen-code")).toBe(true));
    rerender({ ...props, agent: OTHER_ACP });
    await waitFor(() => expect(answers.has("codex-acp")).toBe(true));

    await act(async () => answers.get("codex-acp")?.(structuredClone(PROBED)));

    expect(result.current.isProbing("codex-acp")).toBe(false);
    expect(result.current.isProbing("qwen-code")).toBe(true);
  });

  it("tells the backend when the agent's options are already known, so it need not open a session for them", async () => {
    const spy = vi.spyOn(tauriInternals(), "invoke").mockResolvedValue(structuredClone(PROBED));
    const props = deps({ isKnown: (id) => id === "qwen-code" });

    renderHook(() => useAgentProbe(props));

    await waitFor(() => expect(props.onProbed).toHaveBeenCalledTimes(1));
    expect(probeCalls(spy)[0][1]).toEqual({ profileId: "qwen-code", cwd: CWD, needsOptions: false });
  });
});
