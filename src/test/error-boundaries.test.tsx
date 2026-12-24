import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type FakeTauriStore } from "./setup";
import { openInspectorTab } from "./inspector-helpers";
import { WindowBoundary } from "../components/WindowProblem";
import { usePersistedState } from "../hooks/usePersistedState";
import { useTranscripts } from "../hooks/useTranscripts";
import type { ChatMessage, Session } from "../types";
import App from "../App";

/** What the mocked parts below refuse to draw. */
const broken = vi.hoisted(() => ({ overview: false, files: false, run: "" }));

vi.mock("../components/overview/OverviewCard", async (load) => {
  const real = await load<typeof import("../components/overview/OverviewCard")>();
  return {
    ...real,
    OverviewCard: (props: Parameters<typeof real.OverviewCard>[0]) => {
      if (broken.overview) throw new Error("no overview");
      return <real.OverviewCard {...props} />;
    },
  };
});

vi.mock("../components/FilesPanel", async (load) => {
  const real = await load<typeof import("../components/FilesPanel")>();
  return {
    ...real,
    FilesPanel: () => {
      if (broken.files) throw new Error("no files");
      return <p>The file tree</p>;
    },
  };
});

vi.mock("../components/compare/CompareRunPanel", async (load) => {
  const real = await load<typeof import("../components/compare/CompareRunPanel")>();
  return {
    ...real,
    CompareRunPanel: (props: Parameters<typeof real.CompareRunPanel>[0]) => {
      if (broken.run === props.run.id) throw new Error("no run");
      return <p>The panel of {props.run.name}</p>;
    },
  };
});

function fakeStore(): FakeTauriStore {
  return (window as unknown as { __FAKE_TAURI_STORE__: FakeTauriStore }).__FAKE_TAURI_STORE__;
}

const FOLDER = "/Users/test/developer/zorvo";

const reply = (id: string, patch: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role: "agent", content: "", timestamp: 2, isComplete: true, ...patch }) as ChatMessage;

/** Two ended sessions, the newest with these messages. */
function seed(messages: ChatMessage[]) {
  const session = (id: string, name: string, createdAt: number) => ({
    id, name, profileId: "claude-code", cwd: FOLDER, status: "terminated" as const, createdAt, transport: "acp" as const,
  });
  fakeStore().state.sessions = [session("s-new", "Newest session", 9), session("s-old", "Older session", 1)];
  fakeStore().transcripts["s-new"] = messages;
  fakeStore().transcripts["s-old"] = [reply("m-old", { content: "The older reply" })];
}

async function renderApp() {
  await act(async () => {
    render(<App />);
  });
}

beforeEach(() => {
  // React reports every caught error here; the tests cause them on purpose.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  broken.overview = false;
  broken.files = false;
  broken.run = "";
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

describe("something that cannot be drawn", () => {
  it("shows a reply Markdown cannot draw as its text, with the rest of the window around it", async () => {
    const nested = ">".repeat(3000);
    seed([reply("m-1", { content: `${nested} deep` }), reply("m-2", { content: "The reply after it" })]);

    await renderApp();

    expect(await screen.findByText("The reply after it")).toBeInTheDocument();
    expect(screen.getByText((text) => text.startsWith(">>>"))).toHaveTextContent("deep");
    expect(screen.getAllByText("Older session").length).toBeGreaterThan(0);
  });

  it("shows a message whose other parts cannot be drawn as its text", async () => {
    seed([reply("m-1", { content: "What it said", tools: [null] as never }), reply("m-2", { content: "The reply after it" })]);
    const { MessageRow } = await import("../components/chat/MessageRow");
    const props = { agentName: "Claude Code", isLast: true, isCurrentTurn: false, showActions: false, copied: false, speaking: false, readAloudSupported: false, onCopy: () => {}, onToggleReadAloud: () => {} };

    const { rerender } = render(<MessageRow {...props} message={reply("m-1", { content: "What it said", tools: [null] as never })} />);
    expect(screen.getByText("What it said")).toBeInTheDocument();
    expect(screen.getByText("Zorvo could not draw this message. This is its text.")).toBeInTheDocument();

    rerender(<MessageRow {...props} message={reply("m-1", { content: "What it said, whole again" })} />);
    expect(screen.getByText("What it said, whole again")).toBeInTheDocument();
    expect(screen.queryByText(/could not draw this message/)).toBeNull();
  });

  it("keeps the sidebar when a session cannot be drawn, and another one can be picked", async () => {
    broken.overview = true;
    seed([reply("m-1", { content: "The newest reply" })]);
    await renderApp();

    expect(await screen.findByText("Zorvo could not draw this session")).toBeInTheDocument();
    broken.overview = false;
    await act(async () => {
      fireEvent.click(screen.getByText("Older session"));
    });

    expect(await screen.findByText("The older reply")).toBeInTheDocument();
    expect(screen.queryByText("Zorvo could not draw this session")).toBeNull();
  });

  describe("a compare run's panel that cannot be drawn", () => {
    const pick = async (name: RegExp) => {
      const row = await within(screen.getByRole("complementary")).findByRole("button", { name });
      await act(async () => {
        fireEvent.click(row);
      });
    };

    beforeEach(async () => {
      const session = (id: string, name: string, profileId: string, compareRunId: string) => ({
        id, name, profileId, cwd: FOLDER, status: "terminated" as const, createdAt: 1, transport: "acp" as const, compareRunId,
      });
      fakeStore().state.sessions = [
        session("s-1", "Fix the login", "claude-acp", "run-1"),
        session("s-2", "Fix the login", "qwen-code", "run-1"),
        session("s-3", "Write the docs", "claude-acp", "run-2"),
        session("s-4", "Write the docs", "qwen-code", "run-2"),
      ];
      broken.run = "run-1";
      await renderApp();
      await pick(/Fix the login.*2 agents/);
      expect(await screen.findByText("Zorvo could not draw this session")).toBeInTheDocument();
    });

    it("gives way to another run", async () => {
      await pick(/Write the docs.*2 agents/);

      expect(await screen.findByText("The panel of Write the docs")).toBeInTheDocument();
      expect(screen.queryByText("Zorvo could not draw this session")).toBeNull();
    });

    it("gives way to a new session", async () => {
      await pick(/^New session$/);

      expect(screen.queryByText("Zorvo could not draw this session")).toBeNull();
      expect(screen.getByRole("textbox", { name: "Prompt" })).toBeInTheDocument();
    });
  });

  it("keeps the chat and the inspector's tabs when a panel cannot be drawn", async () => {
    broken.files = true;
    seed([reply("m-1", { content: "The newest reply" })]);
    await renderApp();
    await openInspectorTab("Files");

    const inspector = screen.getByRole("region", { name: "Inspector" });
    expect(await within(inspector).findByText("Zorvo could not draw this panel.")).toBeInTheDocument();
    expect(screen.getByText("The newest reply")).toBeInTheDocument();

    broken.files = false;
    await act(async () => {
      fireEvent.click(within(inspector).getByRole("button", { name: "Try again" }));
    });
    expect(within(inspector).getByText("The file tree")).toBeInTheDocument();
  });

  it("offers a reload, and one that opens no session, when the window itself cannot be drawn", () => {
    const Broken = () => {
      throw new Error("no window");
    };
    const onReload = vi.fn();
    render(
      <WindowBoundary onReload={onReload}>
        <Broken />
      </WindowBoundary>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(onReload).toHaveBeenLastCalledWith({ opensNewSession: false });
    fireEvent.click(screen.getByRole("button", { name: "Reload to a new session" }));
    expect(onReload).toHaveBeenLastCalledWith({ opensNewSession: true });
  });

  it("writes what was still waiting to be saved when the window itself cannot be drawn", async () => {
    seed([]);
    const said = reply("m-1", { content: "The last thing it said" });
    let hooks!: ReturnType<typeof usePersistedState> & ReturnType<typeof useTranscripts>;
    const Window = ({ isBroken }: { isBroken: boolean }) => {
      hooks = { ...usePersistedState(() => {}), ...useTranscripts(() => {}) };
      if (isBroken) throw new Error("no window");
      return null;
    };
    const view = (isBroken: boolean) => (
      <WindowBoundary>
        <Window isBroken={isBroken} />
      </WindowBoundary>
    );
    const { rerender } = render(view(false));
    await waitFor(() => expect(hooks.isLoaded).toBe(true));
    act(() => {
      hooks.updateMessages("s-new", () => [said]);
      hooks.updateState((prev) => ({ ...prev, sessions: prev.sessions.filter(({ id }) => id === "s-new") }));
    });
    expect(fakeStore().transcripts["s-new"]).toEqual([]);

    // Well before either save's own timer.
    await act(async () => rerender(view(true)));

    expect(screen.getByText("Zorvo could not draw this window")).toBeInTheDocument();
    expect(fakeStore().transcripts["s-new"]).toEqual([said]);
    expect((fakeStore().state.sessions as Session[]).map(({ id }) => id)).toEqual(["s-new"]);
  });

  it("says that the agents' work is no longer saved while the window cannot be drawn", () => {
    const Broken = () => {
      throw new Error("no window");
    };
    render(
      <WindowBoundary>
        <Broken />
      </WindowBoundary>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("What the agents write from now on is not saved.");
    expect(screen.queryByText(/Your sessions are saved/)).toBeNull();
  });

  it("starts on a new session after that reload, and only that once", async () => {
    window.history.replaceState(null, "", "/?start=new");
    seed([reply("m-1", { content: "The newest reply" })]);
    await renderApp();

    await waitFor(() => expect(screen.getAllByText("Newest session").length).toBeGreaterThan(0));
    expect(screen.queryByText("The newest reply")).toBeNull();
    expect(window.location.search).toBe("");
  });

  it("says so when the app's own code cannot be loaded", async () => {
    vi.resetModules();
    vi.doMock("../App", () => {
      throw new Error("no chunk");
    });
    document.body.innerHTML = '<div id="root"></div>';

    await act(async () => {
      await import("../main");
    });

    expect(await screen.findByRole("button", { name: "Reload" })).toBeInTheDocument();
    vi.doUnmock("../App");
  });
});
