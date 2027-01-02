import { describe, expect, it } from "vitest";
import { MAX_CHILD_TASKS, applyChildSessionUpdate, capTasks, mergeAgentTasks } from "../lib/child-session-tasks";
import type { AgentTask, AgentTasks } from "../lib/agent-tasks";

describe("applyChildSessionUpdate", () => {
  it("tracks created, running, tool updates, and completed lifecycle for an OpenCode child subagent", () => {
    const base = {
      rootSessionId: "ses_parent",
      childSessionId: "ses_child_1",
      parentSessionId: "ses_parent",
      depth: 1,
      title: "Builder check on redesign spec",
    };

    let tasks: AgentTask[] = [];
    tasks = applyChildSessionUpdate(tasks, { ...base, type: "status", status: "created" }, 1_000);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: "ses_child_1",
      label: "Builder check on redesign spec",
      status: "working",
      isBackground: true,
      startedAt: 1_000,
      lastActivityAt: 1_000,
      activities: [],
    });

    tasks = applyChildSessionUpdate(tasks, { ...base, type: "status", status: "running" }, 1_500);
    expect(tasks[0].startedAt).toBe(1_000);
    expect(tasks[0].lastActivityAt).toBe(1_500);
    expect(tasks[0].status).toBe("working");

    tasks = applyChildSessionUpdate(
      tasks,
      {
        ...base,
        type: "update",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "ses_child_1:call_1",
          title: "Builder check on redesign spec: read",
          kind: "read",
          status: "in_progress",
        },
      },
      2_000,
    );
    expect(tasks[0].lastActivityAt).toBe(2_000);
    expect(tasks[0].activities).toEqual([{ name: "read", description: "", at: 2_000 }]);

    tasks = applyChildSessionUpdate(tasks, { ...base, type: "status", status: "completed" }, 5_000);
    expect(tasks[0].status).toBe("done");
    expect(tasks[0].endedAt).toBe(5_000);
    expect(tasks[0].lastActivityAt).toBe(5_000);

    // Late update after completion must not resurrect the task back to working.
    tasks = applyChildSessionUpdate(
      tasks,
      {
        ...base,
        type: "update",
        update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "late" } },
      },
      6_000,
    );
    expect(tasks[0].status).toBe("done");
    expect(tasks[0].endedAt).toBe(5_000);
  });

  it("maps failed and interrupted statuses and allows a child to start a later round when running arrives again", () => {
    const base = {
      rootSessionId: "ses_parent",
      childSessionId: "ses_child_2",
      parentSessionId: "ses_parent",
      depth: 1,
      title: "Code review",
    };

    let tasks = applyChildSessionUpdate([], { ...base, type: "status", status: "running" }, 1_000);
    tasks = applyChildSessionUpdate(tasks, { ...base, type: "status", status: "interrupted" }, 2_000);
    expect(tasks[0].status).toBe("stopped");
    expect(tasks[0].endedAt).toBe(2_000);

    // Follow-up sent to the same subagent session re-opens it.
    tasks = applyChildSessionUpdate(tasks, { ...base, type: "status", status: "running" }, 3_000);
    expect(tasks[0].status).toBe("working");
    expect(tasks[0].endedAt).toBeUndefined();

    tasks = applyChildSessionUpdate(tasks, { ...base, type: "status", status: "failed" }, 4_000);
    expect(tasks[0].status).toBe("failed");
    expect(tasks[0].endedAt).toBe(4_000);
  });

  it("ignores malformed payloads and bounds activity history to 5 entries", () => {
    const base = { rootSessionId: "p", childSessionId: "c-1", title: "Audit" };
    expect(applyChildSessionUpdate([], null, 1)).toEqual([]);
    expect(applyChildSessionUpdate([], { childSessionId: "" }, 1)).toEqual([]);

    let tasks = applyChildSessionUpdate([], { ...base, type: "status", status: "running" }, 1_000);
    for (let i = 1; i <= 7; i += 1) {
      tasks = applyChildSessionUpdate(
        tasks,
        {
          ...base,
          type: "update",
          update: { sessionUpdate: "tool_call", toolCallId: `c-1:${i}`, title: `Audit: step-${i}` },
        },
        1_000 + i * 100,
      );
    }
    expect(tasks[0].activities).toHaveLength(5);
    expect(tasks[0].activities.map((a) => a.name)).toEqual(["step-3", "step-4", "step-5", "step-6", "step-7"]);
  });
});

describe("mergeAgentTasks", () => {
  it("returns null when neither polled nor live child tasks exist", () => {
    expect(mergeAgentTasks(null, undefined)).toBeNull();
    expect(mergeAgentTasks(undefined, { tasks: [], asOf: 100 })).toBeNull();
  });

  it("merges polled and live child tasks using the latest timestamp", () => {
    const polled: AgentTasks = {
      asOf: 1_000,
      more: 0,
      tasks: [{ id: "q-1", label: "Qwen agent", description: "", status: "working", isBackground: true, activities: [] }],
    };
    const live = {
      asOf: 2_000,
      tasks: [{ id: "oc-1", label: "OpenCode subagent", description: "", status: "working" as const, isBackground: true, activities: [] }],
    };

    const merged = mergeAgentTasks(polled, live);
    expect(merged?.asOf).toBe(2_000);
    expect(merged?.tasks.map((t) => t.id)).toEqual(["q-1", "oc-1"]);
  });
});

describe("capTasks", () => {
  const task = (id: string, status: AgentTask["status"]): AgentTask => ({ id, label: id, description: "", status, isBackground: true, activities: [] });

  it("keeps a working task over a finished one when there is no room for both", () => {
    const working = Array.from({ length: MAX_CHILD_TASKS }, (_, index) => task(`working-${index}`, "working"));
    expect(capTasks([...working, task("finished", "done")]).map((kept) => kept.id)).toEqual(working.map((kept) => kept.id));
  });
});
