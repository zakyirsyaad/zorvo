import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, renderHook, screen, act, fireEvent, waitFor, within } from "@testing-library/react";
import { deleteFromRow, openRowMenu } from "./sidebar-helpers";
import { fakeProfiles } from "./fixtures/agents";
import type { FakeTauriStore } from "./setup";
import type { Session } from "../types";

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}));

import App from "../App";
import { useAcpEngine } from "../hooks/session-engine/useAcpEngine";
import { OLD_PRIVATE_SESSION_NOTE } from "../lib/old-private-session";

type TauriInternals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };

const tauriInternals = () => (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
const fakeStore = () => (window as unknown as { __FAKE_TAURI_STORE__: FakeTauriStore }).__FAKE_TAURI_STORE__;
const NAME = "Review the contract";
const OPENING = ["acp_start_session", "acp_reopen_session", "acp_fork_session", "acp_import_session", "acp_prompt"];

const row = () => within(screen.getByRole("complementary")).getByText(NAME).closest("li") as HTMLElement;

/** The app with one session saved by a version that had Private mode, on screen. */
async function openOldSession() {
  fakeStore().state.sessions = [
    {
      id: "s-1",
      name: NAME,
      profileId: "qwen",
      cwd: "/Users/test/developer/zorvo",
      status: "terminated",
      createdAt: 1,
      transport: "acp",
      acpSessionId: "acp-1",
      privateMode: { modelId: "Qwen/Qwen3.8-27B", sessionCap: 200 },
      privateUsage: { credits: 12 },
    },
  ];
  fakeStore().transcripts["s-1"] = [
    { id: "m-1", role: "user", content: "read this clause", timestamp: 1 },
    {
      id: "m-2",
      role: "agent",
      content: "The clause is fine.",
      timestamp: 2,
      isComplete: true,
      verification: { state: "verified", kind: "provider_tee", signed: 1, total: 1 },
    },
  ];
  const spy = vi.spyOn(tauriInternals(), "invoke");
  await act(async () => {
    render(<App />);
  });
  await act(async () => {
    fireEvent.click(within(screen.getByRole("complementary")).getByText(NAME));
  });
  await screen.findByText("The clause is fine.");
  return spy;
}

const opened = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map(([cmd]) => cmd as string).filter((cmd) => OPENING.includes(cmd));

describe("a session from the removed Private mode", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows its conversation and one sentence, and offers no way to go on", async () => {
    const spy = await openOldSession();

    expect(screen.getByText(OLD_PRIVATE_SESSION_NOTE)).toBeInTheDocument();
    const prompt = screen.getByRole("textbox", { name: "Prompt" });
    expect(prompt).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Rewind to here" })).toBeNull();
    expect(screen.queryByRole("button", { name: /fork/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Agent: / })).toBeNull();

    await act(async () => {
      fireEvent.keyDown(prompt, { key: "Enter" });
    });
    expect(opened(spy)).toEqual([]);
  });

  it("reads the same when its agent was removed, with no offer to add the agent", async () => {
    fakeStore().state.settings.enabledAgents = ["claude-code"];
    await openOldSession();

    expect(screen.getByText(OLD_PRIVATE_SESSION_NOTE)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Prompt" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Add Qwen Code" })).toBeNull();
  });

  it("can still be renamed, and is saved without its old private fields", async () => {
    await openOldSession();
    await openRowMenu(row());
    await act(async () => {
      fireEvent.click(within(row()).getByRole("menuitem", { name: "Rename" }));
    });
    const field = screen.getByRole("textbox", { name: `Rename ${NAME}` });
    await act(async () => {
      fireEvent.change(field, { target: { value: "Contract notes" } });
      fireEvent.keyDown(field, { key: "Enter" });
    });

    await waitFor(() => expect(fakeStore().state.sessions[0]).toMatchObject({ name: "Contract notes", wasPrivate: true }));
    expect(fakeStore().state.sessions[0]).not.toHaveProperty("privateMode");
    expect(fakeStore().state.sessions[0]).not.toHaveProperty("privateUsage");
  });

  it("can still be archived", async () => {
    await openOldSession();
    await openRowMenu(row());
    await act(async () => {
      fireEvent.click(within(row()).getByRole("menuitem", { name: "Archive" }));
    });

    expect(await screen.findByRole("button", { name: "Archived (1)" })).toBeInTheDocument();
  });

  it("can still be deleted", async () => {
    await openOldSession();
    await deleteFromRow(row);

    await waitFor(() => expect(fakeStore().state.sessions).toEqual([]));
    expect(fakeStore().transcripts["s-1"]).toBeUndefined();
  });
});

describe("useAcpEngine and an old private session", () => {
  afterEach(() => vi.restoreAllMocks());

  const session: Session = {
    id: "s-1",
    name: NAME,
    profileId: "qwen-code",
    cwd: "/w",
    status: "terminated",
    createdAt: 1,
    transport: "acp",
    acpSessionId: "acp-1",
  };

  const engine = (listed: Session, reportError: (message: string) => void) =>
    renderHook(() =>
      useAcpEngine({
        sessions: [listed],
        agents: fakeProfiles,
        updateMessages: () => {},
        patchSession: () => {},
        reportError,
        rememberOptions: () => {},
        onAuthRequired: () => {},
      }),
    ).result;

  it("starts, resumes and forks none, and says why", async () => {
    const spy = vi.spyOn(tauriInternals(), "invoke");
    const reportError = vi.fn();
    const old: Session = { ...session, wasPrivate: true };
    const result = engine(old, reportError);

    await act(async () => {
      expect(await result.current.start(old)).toBe(false);
      expect(await result.current.resume(old, "acp-1")).toBe(false);
      expect(await result.current.fork("s-0", old)).toBe(false);
    });

    expect(opened(spy)).toEqual([]);
    expect(reportError.mock.calls).toEqual([[OLD_PRIVATE_SESSION_NOTE], [OLD_PRIVATE_SESSION_NOTE], [OLD_PRIVATE_SESSION_NOTE]]);
  });

  it("words the backend's own refusal the same way", async () => {
    vi.spyOn(tauriInternals(), "invoke").mockImplementation((cmd) =>
      cmd === "acp_reopen_session" ? Promise.reject("private_session") : Promise.resolve(undefined),
    );
    const reportError = vi.fn();
    const result = engine(session, reportError);

    await act(async () => {
      expect(await result.current.resume(session, "acp-1")).toBe(false);
    });

    expect(reportError).toHaveBeenCalledExactlyOnceWith(OLD_PRIVATE_SESSION_NOTE);
  });
});
