import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { AgentChipRow } from "../components/composer/AgentChipRow";
import { shownTiles } from "../lib/agent-tiles";
import type { AgentChoice } from "../lib/composer-controls";

const choice = (value: string, name: string, extra: Partial<AgentChoice> = {}): AgentChoice => ({
  value,
  label: name,
  name,
  ...extra,
});

const SIX = ["a", "b", "c", "d", "e", "f"].map((id) => ({ value: id }));
const ids = (tiles: readonly { value: string }[]) => tiles.map((tile) => tile.value).join("");

describe("shownTiles", () => {
  it("shows the first four agents in use, in their order", () => {
    expect(ids(shownTiles(SIX, ["a"]))).toBe("abcd");
    expect(ids(shownTiles(SIX.slice(0, 2), ["a"]))).toBe("ab");
    expect(ids(shownTiles([], []))).toBe("");
  });

  it("gives a chosen agent outside the four the place of the last tile that is not chosen", () => {
    expect(ids(shownTiles(SIX, ["e"]))).toBe("abce");
    expect(ids(shownTiles(SIX, ["a", "f"]))).toBe("abcf");
    expect(ids(shownTiles(SIX, ["d", "e"]))).toBe("abed");
  });

  it("places several chosen agents from outside, each on a tile that is not chosen", () => {
    expect(ids(shownTiles(SIX, ["a", "e", "f"]))).toBe("abfe");
  });

  it("changes nothing when all four tiles are chosen", () => {
    expect(ids(shownTiles(SIX, ["a", "b", "c", "d"]))).toBe("abcd");
  });
});

const OPTIONS: AgentChoice[] = [
  choice("claude-acp", "Claude Code", { signIn: "ready" }),
  choice("codex-acp", "Codex", { signIn: "ready" }),
  choice("gemini", "Gemini CLI", { signIn: "unchecked" }),
  choice("qwen-code", "Qwen Code", {
    signIn: "needed",
    blockedBy: "sign-in",
    disabledReason: "You need to sign in first.",
  }),
  choice("pi", "Pi", { blockedBy: "install", disabledReason: "You need to install it first." }),
];

function renderRow(selected: string[], extra: Partial<Parameters<typeof AgentChipRow>[0]> = {}) {
  const onChange = vi.fn();
  const onPick = vi.fn();
  const onToggle = vi.fn();
  render(
    <AgentChipRow
      options={OPTIONS}
      selected={selected}
      canTick
      isOpen={false}
      onToggle={onToggle}
      onChange={onChange}
      onPick={onPick}
      {...extra}
    />,
  );
  return { onChange, onPick, onToggle };
}

const group = () => screen.getByRole("group", { name: "Agents for this task" });

describe("Option A draft agent selector (AgentChipRow)", () => {
  it("shows a single Agent dropdown trigger, separate model slot, and explicit Compare button in normal mode", () => {
    renderRow(["claude-acp"], {
      modelOf: () => <button type="button">Opus 4</button>,
    });

    const trigger = within(group()).getByRole("button", { name: "All agents" });
    expect(trigger).toHaveTextContent("Claude Code");
    expect(within(group()).getByRole("button", { name: "Opus 4" })).toBeInTheDocument();
    expect(within(group()).getByRole("button", { name: "Compare" })).toBeInTheDocument();
    // Normal mode does not render a horizontal row of all 4 agents.
    expect(document.querySelectorAll("[data-agent-tile]")).toHaveLength(0);
  });

  it("hides Compare outside a repository or when Private mode locks the row", () => {
    const { rerender } = render(
      <AgentChipRow
        options={OPTIONS}
        selected={["claude-acp"]}
        canTick={false}
        isOpen={false}
        onToggle={vi.fn()}
        onChange={vi.fn()}
        onPick={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Compare" })).toBeNull();

    rerender(
      <AgentChipRow
        options={OPTIONS}
        selected={["qwen-code"]}
        canTick
        lockedTo={{ agentId: "qwen-code", reason: "Private mode runs on Qwen Code." }}
        isOpen={false}
        onToggle={vi.fn()}
        onChange={vi.fn()}
        onPick={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Compare" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "All agents" });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute("title", "Private mode runs on Qwen Code.");
  });

  it("switches to Compare mode when clicking Compare and exits cleanly back to the first agent", () => {
    const { onPick, onToggle } = renderRow(["claude-acp"]);
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Exit compare" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All agents" })).toHaveTextContent("Add agent");

    fireEvent.click(screen.getByRole("button", { name: "Exit compare" }));
    expect(screen.getByRole("button", { name: "Compare" })).toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("renders removable agent pills with separate models when 2+ agents are selected and calls onPick on Exit compare", () => {
    const { onChange, onPick } = renderRow(["claude-acp", "codex-acp"], {
      modelOf: (agentId) => <button type="button">{agentId === "claude-acp" ? "Opus" : "gpt-5-codex"}</button>,
    });

    expect(document.querySelectorAll('[data-agent-tile][aria-pressed="true"]')).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Opus" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "gpt-5-codex" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    expect(onChange).toHaveBeenCalledWith("codex-acp");

    fireEvent.click(screen.getByRole("button", { name: "Exit compare" }));
    expect(onPick).toHaveBeenCalledWith("claude-acp");
  });
});
