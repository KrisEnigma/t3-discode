import { describe, expect, it } from "vitest";
import {
  extractPriorRunCompletedAssistantItems,
  extractTraceItems,
  formatQueuedConfirmationMessage,
  groupAssistantItemsByRun,
} from "../src/discord/bridge.js";
import type { T3ThreadReadResult } from "../src/mcp/client.js";

describe("queued turn delivery helpers", () => {
  it("extracts completed assistant messages from a prior run while a queued run is active", () => {
    const readRes: T3ThreadReadResult = {
      thread: {
        threadId: "t-1",
        status: "running",
        activeRunId: "run:12",
        latestRunId: "run:12",
      },
      items: [
        {
          itemId: "u-11",
          runId: "run:11",
          position: 138,
          type: "user_message",
          status: "completed",
          text: "first prompt",
        },
        {
          itemId: "a-11",
          runId: "run:11",
          position: 150,
          type: "assistant_message",
          status: "completed",
          text: "Turn 11 answer",
        },
        {
          itemId: "u-12",
          runId: "run:12",
          position: 152,
          type: "user_message",
          status: "completed",
          text: "queued prompt",
        },
        {
          itemId: "a-12",
          runId: "run:12",
          position: 155,
          type: "assistant_message",
          status: "running",
          text: "Turn 12 partial answer",
        },
      ],
    };

    const prior = extractPriorRunCompletedAssistantItems(readRes, 136);
    expect(prior).toHaveLength(1);
    expect(prior[0]!.position).toBe(150);
    expect(prior[0]!.text).toBe("Turn 11 answer");
  });

  it("does not flush an active run's own assistant message before the run finishes", () => {
    const readRes: T3ThreadReadResult = {
      thread: {
        threadId: "t-1",
        status: "running",
        activeRunId: "run:11",
      },
      items: [
        {
          itemId: "u-11",
          runId: "run:11",
          position: 138,
          type: "user_message",
          status: "completed",
          text: "first prompt",
        },
        {
          itemId: "a-11",
          runId: "run:11",
          position: 142,
          type: "assistant_message",
          status: "completed",
          text: "Intermediate comment before tool call",
        },
      ],
    };

    expect(extractPriorRunCompletedAssistantItems(readRes, 136)).toEqual([]);
  });

  it("falls back to later user_message position when runId is omitted", () => {
    const readRes: T3ThreadReadResult = {
      thread: {
        threadId: "t-1",
        status: "running",
      },
      items: [
        { position: 10, type: "assistant_message", status: "completed", text: "Earlier reply" },
        { position: 11, type: "user_message", status: "completed", text: "Queued follow-up" },
        { position: 12, type: "assistant_message", status: "completed", text: "Current reply" },
      ],
    };

    const prior = extractPriorRunCompletedAssistantItems(readRes, 5);
    expect(prior.map((i) => i.text)).toEqual(["Earlier reply"]);
  });

  it("splits trace items cleanly at maxPosition so prior turn traces land before prior reply", () => {
    const readRes: T3ThreadReadResult = {
      items: [
        { itemId: "r-11", position: 149, type: "reasoning", status: "completed", text: "Turn 11 thinking" },
        { itemId: "a-11", position: 150, type: "assistant_message", status: "completed", text: "Turn 11 reply" },
        { itemId: "r-12", position: 153, type: "reasoning", status: "completed", text: "Turn 12 thinking" },
      ],
    };

    const beforeReply = extractTraceItems(readRes, 136, 150);
    expect(beforeReply).toHaveLength(1);
    expect(beforeReply[0]!.key).toBe("r-11");

    const afterReply = extractTraceItems(readRes, 150);
    expect(afterReply).toHaveLength(1);
    expect(afterReply[0]!.key).toBe("r-12");
  });

  it("groups assistant items by runId so separate turns are never merged into one message", () => {
    const groups = groupAssistantItemsByRun([
      { position: 10, text: "T1 part A", raw: { runId: "run:1" } },
      { position: 11, text: "T1 part B", raw: { runId: "run:1" } },
      { position: 15, text: "T2 reply", raw: { runId: "run:2" } },
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]!.map((x) => x.text)).toEqual(["T1 part A", "T1 part B"]);
    expect(groups[1]!.map((x) => x.text)).toEqual(["T2 reply"]);
  });

  it("emits intermediate assistant commentary inline between tool groups while keeping the final reply for settle", () => {
    const readRes: T3ThreadReadResult = {
      items: [
        {
          itemId: "a-1",
          position: 1966,
          type: "assistant_message",
          status: "completed",
          text: "Buen punto, actualizo el supervisor.",
        },
        {
          itemId: "c-1",
          position: 1967,
          type: "command_execution",
          status: "completed",
          text: "$ Get-CimInstance Win32_Process",
        },
        {
          itemId: "a-2",
          position: 1969,
          type: "assistant_message",
          status: "completed",
          text: "El supervisor anterior murió por uint32. Lo corrijo.",
        },
        {
          itemId: "c-2",
          position: 1970,
          type: "command_execution",
          status: "completed",
          text: "$ Set-Content supervisor.ps1",
        },
        {
          itemId: "a-3",
          position: 1973,
          type: "assistant_message",
          status: "completed",
          text: "Hecho. Confirmé que ahora sí está todo corriendo.",
        },
        {
          itemId: "chk-1",
          position: 1974,
          type: "checkpoint",
          status: "completed",
          text: "[]",
        },
      ],
    };

    const traces = extractTraceItems(readRes, 1965);
    expect(traces).toHaveLength(4);
    expect(traces[0]!.assistantItemKey).toBe("a-1");
    expect(traces[0]!.chunks[0]).toContain("Buen punto");
    expect(traces[1]!.key).toBe("tool-group:c-1");
    expect(traces[1]!.completed).toBe(true);
    expect(traces[2]!.assistantItemKey).toBe("a-2");
    expect(traces[2]!.chunks[0]).toContain("uint32");
    expect(traces[3]!.key).toBe("tool-group:c-2");
    // Final assistant message (1973) is NOT emitted as an inline trace even though checkpoint (1974) follows it
    expect(traces.some((t) => t.assistantItemKey === "a-3")).toBe(false);
  });

  it("emits an inline queued-turn banner before follow-up traces when includeUserMessages is enabled", () => {
    const readRes: T3ThreadReadResult = {
      items: [
        {
          itemId: "u-20",
          position: 200,
          type: "user_message",
          status: "completed",
          text: "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\n\nNow refactor the retry loop",
        },
        {
          itemId: "r-20",
          position: 201,
          type: "reasoning",
          status: "completed",
          text: "Inspecting retry loop",
        },
      ],
    };

    // Default (normal turn): does not echo user_message
    const normal = extractTraceItems(readRes, 199);
    expect(normal).toHaveLength(1);
    expect(normal[0]!.key).toBe("r-20");

    // Queued follow-up turn: emits permanent inline banner right before Turn 2 traces
    const queued = extractTraceItems(readRes, 199, undefined, { includeUserMessages: true });
    expect(queued).toHaveLength(2);
    expect(queued[0]!.key).toBe("queued-user:u-20");
    expect(queued[0]!.chunks[0]).toBe("▶️ **Now working on queued message:**\n> Now refactor the retry loop");
    expect(queued[1]!.key).toBe("r-20");
  });

  it("formats queued confirmation messages consistently across button and slash commands", () => {
    expect(formatQueuedConfirmationMessage("Line 1\nLine 2")).toBe(
      "📥 **Queued for next turn:**\n> Line 1\n> Line 2",
    );
  });
});
