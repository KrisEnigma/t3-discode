import { ChannelType, MessageFlags } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  DiscordT3Bridge,
  extractInitialUserMessage,
  extractPriorRunCompletedAssistantItems,
  getPendingSubagents,
  hasPendingInput,
  isWaitingOnlyOnSubagents,
  summarizeSubagentActivity,
} from "../src/discord/bridge.js";
import { buildDiscordThreadName, stripThreadStatusPrefix } from "../src/discord/markdown.js";
import {
  PICKER_CUSTOM_ID_PREFIX,
  buildStopButtonRow,
} from "../src/discord/new-thread-picker.js";
import type { T3ThreadReadResult } from "../src/mcp/client.js";

describe("subagent waiting & status handling", () => {
  it("does not treat waiting on pendingBackgroundTasks as pending user approval/input", () => {
    const readRes: T3ThreadReadResult = {
      thread: {
        threadId: "parent-1",
        status: "waiting",
        pendingRequestCount: 0,
        pendingBackgroundTasks: [
          {
            taskId: "task-1",
            kind: "subagent",
            description: "Fix image attachments",
            childThreadId: "child-1",
          },
        ],
      },
    };

    expect(getPendingSubagents(readRes)).toHaveLength(1);
    expect(hasPendingInput(readRes, "waiting")).toBe(false);
  });

  it("still flags pending input when pendingRequestCount > 0 even with background tasks", () => {
    const readRes: T3ThreadReadResult = {
      thread: {
        threadId: "parent-1",
        status: "waiting",
        pendingRequestCount: 1,
        pendingBackgroundTasks: [
          {
            taskId: "task-1",
            kind: "subagent",
            description: "Fix image attachments",
            childThreadId: "child-1",
          },
        ],
      },
    };

    expect(hasPendingInput(readRes, "waiting")).toBe(true);
  });

  it("still flags pending input when status is waiting with no background tasks", () => {
    const readRes: T3ThreadReadResult = {
      thread: {
        threadId: "parent-1",
        status: "waiting",
        pendingRequestCount: 0,
      },
    };

    expect(hasPendingInput(readRes, "waiting")).toBe(true);
  });

  it("summarizes active subagent activity cleanly", () => {
    expect(
      summarizeSubagentActivity({
        thread: { status: "running", pendingRequestCount: 0 },
        items: [
          { position: 1, type: "reasoning", text: "Checking files" },
          {
            position: 2,
            type: "dynamic_tool",
            text: JSON.stringify({ toolName: "read_file", input: { Path: "/tmp/a.ts" } }),
          },
        ],
      }),
    ).toBe("🔧 `read_file`");

    expect(
      summarizeSubagentActivity({
        thread: { status: "running", pendingRequestCount: 0 },
        items: [{ position: 1, type: "reasoning", text: "Planning edits" }],
      }),
    ).toBe("💭 Thinking…");

    expect(
      summarizeSubagentActivity({
        thread: { status: "running", pendingRequestCount: 0 },
        items: [{ position: 1, type: "assistant_message", text: "Here is the summary" }],
      }),
    ).toBe("✍️ Writing reply…");

    expect(
      summarizeSubagentActivity({
        thread: { status: "waiting", pendingRequestCount: 1 },
        items: [],
      }),
    ).toBe("🔐 Waiting for approval/input");

    expect(
      summarizeSubagentActivity({
        thread: { status: "completed", pendingRequestCount: 0 },
        items: [],
      }),
    ).toBe("✅ Finished");
  });

  it("adds Queue and up to 4 Inspect subagent buttons alongside Stop in buildStopButtonRow", () => {
    const base = buildStopButtonRow("disc-1").toJSON();
    expect(base.components).toHaveLength(2);

    const withOne = buildStopButtonRow("disc-1", [
      { ref: "abc123", label: "Inspect subagent" },
    ]).toJSON();
    expect(withOne.components).toHaveLength(3);
    expect((withOne.components[2] as { custom_id?: string }).custom_id).toBe(
      `${PICKER_CUSTOM_ID_PREFIX.inspectSubagent}abc123`,
    );

    const withSix = buildStopButtonRow(
      "disc-1",
      Array.from({ length: 6 }, (_, i) => ({ ref: `r${i}`, label: `Inspect: sub ${i}` })),
    ).toJSON();
    expect(withSix.components).toHaveLength(5);
  });

  it("extracts the earliest user_message as the delegated task context", () => {
    const first = extractInitialUserMessage({
      items: [
        { position: 5, type: "assistant_message", text: "Working on it" },
        { position: 2, type: "user_message", text: "Follow-up" },
        { position: 0, type: "user_message", text: "Inspect bridge.ts and fix chunking" },
      ],
    });
    expect(first?.position).toBe(0);
    expect(first?.text).toBe("Inspect bridge.ts and fix chunking");
  });

  it("posts the delegated task context from the main agent when attaching a subagent thread", async () => {
    const sentMessages: Array<{ content?: string; flags?: number }> = [];
    const mockDiscordThread = {
      id: "d-sub-1",
      name: "🔄 Subagent task",
      send: vi.fn(async (payload: { content?: string; flags?: number }) => {
        sentMessages.push(payload);
        return { id: `m-${sentMessages.length}` };
      }),
      members: { add: vi.fn(async () => undefined) },
    };

    const mockChannel = {
      id: "chan-1",
      type: ChannelType.GuildText,
      threads: {
        create: vi.fn(async () => mockDiscordThread),
      },
    };

    const mockT3 = {
      readThread: vi.fn(async () => ({
        thread: {
          threadId: "t-sub-1",
          parentThreadId: "t-parent-1",
          title: "Audit notifications",
          status: "completed",
          model: "gemini-4-neon",
        },
        items: [
          {
            itemId: "u-0",
            position: 0,
            type: "user_message",
            text: "Review bridge.ts for duplicate notification bugs and summarize findings.",
            textTruncated: true,
          },
          {
            itemId: "a-1",
            position: 1,
            type: "assistant_message",
            text: "Found 2 duplicate notification sources.",
          },
        ],
      })),
      readFullItemText: vi.fn(
        async () =>
          "Review bridge.ts for duplicate notification bugs and summarize findings.\n\nFocus on sendChunked and postOpsInboxAlert.",
      ),
      configureThread: vi.fn(async () => ({})),
    };

    const mockStore = {
      getThreadByT3Id: (id: string) =>
        id === "t-parent-1"
          ? { discordThreadId: "d-parent-1", t3ThreadId: "t-parent-1" }
          : undefined,
      bindThread: vi.fn(async (input: Record<string, unknown>) => ({
        ...input,
        createdAt: "2026-12-18T00:00:00.000Z",
        updatedAt: "2026-12-18T00:00:00.000Z",
      })),
    };

    const mockLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const bridge = new DiscordT3Bridge(
      { discordToken: "tok", discordClientId: "cid", allowedUserIds: new Set(["u-1"]) } as never,
      mockT3 as never,
      mockStore as never,
      mockLogger as never,
    );

    const attachThreadToChannel = (
      bridge as unknown as {
        attachThreadToChannel: (
          channel: typeof mockChannel,
          threadId: string,
          userId: string | undefined,
          envId?: string,
          envLabel?: string,
          opts?: { isSubagent?: boolean; parentDiscordThreadId?: string },
        ) => Promise<string>;
      }
    ).attachThreadToChannel.bind(bridge);

    await attachThreadToChannel(mockChannel, "t-sub-1", "u-1", undefined, undefined, {
      isSubagent: true,
      parentDiscordThreadId: "d-parent-1",
    });

    expect(mockT3.readFullItemText).toHaveBeenCalledTimes(1);
    expect(sentMessages[0]?.content).toContain("🤖 **Attached Subagent Thread**");
    expect(sentMessages[0]?.content).toContain("<#d-parent-1>");
    expect(sentMessages[0]?.flags).toBe(MessageFlags.SuppressNotifications);
    expect(sentMessages[1]?.content).toContain("📋 **Delegated task context** (from <#d-parent-1>):");
    expect(sentMessages[1]?.content).toContain("Focus on sendChunked and postOpsInboxAlert.");
    expect(sentMessages[1]?.flags).toBe(MessageFlags.SuppressNotifications);
    expect(sentMessages[2]?.content).toContain("Found 2 duplicate notification sources.");
    expect(sentMessages[2]?.flags).toBe(MessageFlags.SuppressNotifications);
  });

  it("records delegating status without adding a status emoji prefix to Discord thread names", async () => {
    const delegatingName = buildDiscordThreadName({
      title: "Refactor bridge",
      model: "gemini-4-neon",
      status: "delegating",
    });
    expect(delegatingName).toBe("Refactor bridge [gemini-4-neon]");
    expect(stripThreadStatusPrefix("🤖 Refactor bridge [gemini-4-neon]")).toBe(
      "Refactor bridge [gemini-4-neon]",
    );

    const syncDiscordThreadName = vi.fn(async () => undefined);
    const refreshOpsDashboard = vi.fn(async () => undefined);
    const binding = {
      discordThreadId: "d-parent-9",
      discordChannelId: "d-chan-1",
      t3ThreadId: "t-parent-9",
      baseTitle: "Refactor bridge",
      currentModel: "gemini-4-neon",
      currentStatus: "working" as const,
      lastReadPosition: -1,
      createdByUserId: "u-1",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const fakeThreadChannel = {
      id: "d-parent-9",
      name: "🔄 Refactor bridge [gemini-4-neon]",
      sendTyping: vi.fn(async () => undefined),
    };
    const tracker = {
      t3ThreadId: binding.t3ThreadId,
      discordThreadId: binding.discordThreadId,
      startedAt: Date.now(),
      lastTypingAt: Date.now(),
      statusMessage: { edit: vi.fn(async () => undefined) },
      lastPreviewHash: "old",
      thinkingMessages: new Map(),
      thinkingTextCache: new Map(),
      completedTraceKeys: new Set(),
      hydratedItemTexts: new Map(),
      attachedImageKeys: new Set(),
      deliveredAssistantKeys: new Set(),
      deliveredAssistantPositions: new Set(),
    };

    const fakeBridge = {
      attachLinkedThreads: vi.fn(),
      activeTurns: new Map([[binding.t3ThreadId, tracker]]),
      store: { getThreadByT3Id: () => binding },
      withThreadLock: async (_id: string, fn: () => Promise<void>) => fn(),
      getDiscordThreadChannel: vi.fn(async () => fakeThreadChannel),
      t3: {
        readThread: vi.fn(async () => ({
          thread: {
            threadId: binding.t3ThreadId,
            title: "Refactor bridge",
            status: "waiting",
            model: "gemini-4-neon",
            pendingRequestCount: 0,
            pendingBackgroundTasks: [
              {
                taskId: "sub-1",
                kind: "subagent",
                description: "Audit bridge",
                childThreadId: "t-child-9",
              },
            ],
          },
          items: [],
        })),
      },
      syncDiscordThreadName,
      refreshOpsDashboard,
      syncThinkingHistory: vi.fn(async () => false),
      syncSecretRequests: vi.fn(async () => undefined),
      closeSecretCards: vi.fn(async () => undefined),
      buildSubagentStatusPreview: vi.fn(async () => ({ body: "🤖 Subagent working", buttons: [] })),
      logger: { debug: vi.fn() },
    };

    const pollActiveTurn = (
      DiscordT3Bridge.prototype as unknown as {
        pollActiveTurn: (t3ThreadId: string) => Promise<void>;
      }
    ).pollActiveTurn;

    await pollActiveTurn.call(fakeBridge, binding.t3ThreadId);

    expect(syncDiscordThreadName).toHaveBeenCalledWith(binding, fakeThreadChannel, {
      title: "Refactor bridge",
      model: "gemini-4-neon",
      status: "delegating",
    });
  });

  it("detects waiting-only-on-subagents and extracts completed assistant replies while subagents run", () => {
    const waitingWithSubagent: T3ThreadReadResult = {
      thread: {
        threadId: "parent-2",
        status: "waiting",
        activeRunId: null,
        latestRunId: "run:8",
        pendingRequestCount: 0,
        pendingBackgroundTasks: [
          {
            taskId: "sub-2",
            kind: "subagent",
            description: "Chat Example",
            childThreadId: "child-2",
          },
        ],
      },
      recentRuns: [{ runId: "run:8", ordinal: 8, status: "completed" }],
      items: [
        {
          itemId: "u-249",
          runId: "run:8",
          position: 249,
          type: "user_message",
          status: "completed",
          text: "vi si hubo novedades",
        },
        {
          itemId: "a-259",
          runId: "run:8",
          position: 259,
          type: "assistant_message",
          status: "completed",
          text: "Sí, en este rato hubo cambios.",
        },
      ],
    };

    expect(isWaitingOnlyOnSubagents(waitingWithSubagent)).toBe(true);
    const items = extractPriorRunCompletedAssistantItems(waitingWithSubagent, 247);
    expect(items.map((i) => i.position)).toEqual([259]);
    expect(items[0]!.text).toBe("Sí, en este rato hubo cambios.");

    // If a run is actively running on the main thread, do not flush early.
    const activeRunWithSubagent: T3ThreadReadResult = {
      ...waitingWithSubagent,
      thread: {
        ...waitingWithSubagent.thread,
        activeRunId: "run:9",
      },
    };
    expect(isWaitingOnlyOnSubagents(activeRunWithSubagent)).toBe(false);
  });

  it("flushes completed assistant replies during pollActiveTurn while background subagents keep status=waiting", async () => {
    const binding = {
      discordThreadId: "d-parent-10",
      discordChannelId: "d-chan-1",
      t3ThreadId: "t-parent-10",
      baseTitle: "Revisión pedidos",
      currentModel: "claude-opus-5-5",
      currentStatus: "delegating" as const,
      lastReadPosition: 247,
      createdByUserId: "auto",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const fakeThreadChannel = {
      id: "d-parent-10",
      name: "🤖 Revisión pedidos [claude-opus-5-5]",
      sendTyping: vi.fn(async () => undefined),
    };
    const tracker = {
      t3ThreadId: binding.t3ThreadId,
      discordThreadId: binding.discordThreadId,
      startedAt: Date.now(),
      lastTypingAt: Date.now(),
      statusMessage: { edit: vi.fn(async () => undefined) },
      lastPreviewHash: "old",
      thinkingMessages: new Map(),
      thinkingTextCache: new Map(),
      completedTraceKeys: new Set(),
      hydratedItemTexts: new Map(),
      attachedImageKeys: new Set(),
      deliveredAssistantKeys: new Set(["a-252"]),
      deliveredAssistantPositions: new Set([252]),
      announceQueuedUserMessage: false,
    };

    const sendAssistantItemsByRun = vi.fn(async () => undefined);
    const clearStatusMessage = vi.fn(async () => undefined);
    const createOrReplaceStatusMessage = vi.fn(async () => ({ edit: vi.fn(async () => undefined) }));
    const updateLastReadPosition = vi.fn(async (_id: string, pos: number) => {
      binding.lastReadPosition = pos;
    });

    const fakeBridge = {
      attachLinkedThreads: vi.fn(),
      activeTurns: new Map([[binding.t3ThreadId, tracker]]),
      queuedFollowUpThreads: new Set<string>(),
      store: {
        getThreadByT3Id: () => binding,
        updateLastReadPosition,
      },
      withThreadLock: async (_id: string, fn: () => Promise<void>) => fn(),
      getDiscordThreadChannel: vi.fn(async () => fakeThreadChannel),
      t3: {
        readThread: vi.fn(async () => ({
          thread: {
            threadId: binding.t3ThreadId,
            title: "Revisión pedidos",
            status: "waiting",
            activeRunId: null,
            latestRunId: "run:8",
            model: "claude-opus-5-5",
            pendingRequestCount: 0,
            pendingBackgroundTasks: [
              {
                taskId: "sub-1",
                kind: "subagent",
                description: "Chat Example",
                childThreadId: "t-child-10",
              },
            ],
          },
          recentRuns: [],
          items: [
            {
              itemId: "u-249",
              runId: "run:8",
              position: 249,
              type: "user_message",
              status: "completed",
              text: "vi si hubo novedades",
            },
            {
              itemId: "a-252",
              runId: "run:8",
              position: 252,
              type: "assistant_message",
              status: "completed",
              text: "Already posted inline",
            },
            {
              itemId: "a-259",
              runId: "run:8",
              position: 259,
              type: "assistant_message",
              status: "completed",
              text: "Sí, en este rato hubo cambios.",
            },
            {
              itemId: "chk-260",
              runId: "run:8",
              position: 260,
              type: "checkpoint",
              status: "completed",
              text: "[]",
            },
          ],
        })),
      },
      syncDiscordThreadName: vi.fn(async () => undefined),
      refreshOpsDashboard: vi.fn(async () => undefined),
      syncThinkingHistory: vi.fn(async () => false),
      syncSecretRequests: vi.fn(async () => undefined),
      closeSecretCards: vi.fn(async () => undefined),
      clearStatusMessage,
      sendAssistantItemsByRun,
      createOrReplaceStatusMessage,
      buildSubagentStatusPreview: vi.fn(async () => ({ body: "🤖 Subagent working", buttons: [] })),
      logger: { debug: vi.fn() },
    };

    const pollActiveTurn = (
      DiscordT3Bridge.prototype as unknown as {
        pollActiveTurn: (t3ThreadId: string) => Promise<void>;
      }
    ).pollActiveTurn;

    await pollActiveTurn.call(fakeBridge, binding.t3ThreadId);

    // Only the undelivered final reply (259) is sent; already-delivered inline item (252) is skipped.
    expect(sendAssistantItemsByRun).toHaveBeenCalledTimes(1);
    const deliveredItems = sendAssistantItemsByRun.mock.calls[0]![2] as Array<{ position: number }>;
    expect(deliveredItems.map((i) => i.position)).toEqual([259]);
    // Cursor advances past checkpoint (260) and tracker stays active without flagging queued-turn banner.
    expect(updateLastReadPosition).toHaveBeenCalledWith(binding.discordThreadId, 260);
    expect(tracker.announceQueuedUserMessage).toBe(false);
    expect(fakeBridge.activeTurns.has(binding.t3ThreadId)).toBe(true);
    expect(createOrReplaceStatusMessage).toHaveBeenCalledTimes(1);
  });

  it("delivers completed assistant replies during syncMappedThreadsFromT3 when waiting only on subagents", async () => {
    const binding = {
      discordThreadId: "d-parent-11",
      discordChannelId: "d-chan-1",
      t3ThreadId: "t-parent-11",
      baseTitle: "Revisión pedidos",
      currentModel: "claude-opus-5-5",
      currentStatus: "delegating" as const,
      lastReadPosition: 247,
      createdByUserId: "auto",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const fakeThreadChannel = { id: "d-parent-11", name: "🤖 Revisión pedidos" };
    const sendChunked = vi.fn(async () => undefined);
    const startActiveTurnTracker = vi.fn();
    const updateLastReadPosition = vi.fn(async (_id: string, pos: number) => {
      binding.lastReadPosition = pos;
    });

    const fakeBridge = {
      attachLinkedThreads: vi.fn(),
      backgroundSyncInFlight: false,
      client: { isReady: () => true },
      activeTurns: new Map(),
      store: {
        listThreadBindings: () => [binding],
        updateLastReadPosition,
      },
      withThreadLock: async (_id: string, fn: () => Promise<void>) => fn(),
      getDiscordThreadChannel: vi.fn(async () => fakeThreadChannel),
      t3: {
        readThread: vi.fn(async () => ({
          thread: {
            threadId: binding.t3ThreadId,
            title: "Revisión pedidos",
            status: "waiting",
            activeRunId: null,
            latestRunId: "run:8",
            model: "claude-opus-5-5",
            pendingRequestCount: 0,
            pendingBackgroundTasks: [
              {
                taskId: "sub-1",
                kind: "subagent",
                description: "Chat Example",
                childThreadId: "t-child-11",
              },
            ],
          },
          recentRuns: [{ runId: "run:8", ordinal: 8, status: "completed" }],
          items: [
            {
              itemId: "u-249",
              runId: "run:8",
              position: 249,
              creationSource: "web",
              type: "user_message",
              status: "completed",
              text: "vi si hubo novedades",
            },
            {
              itemId: "a-259",
              runId: "run:8",
              position: 259,
              type: "assistant_message",
              status: "completed",
              text: "Sí, en este rato hubo cambios.",
            },
          ],
        })),
      },
      sendChunked,
      createOrReplaceStatusMessage: vi.fn(async () => ({ id: "status-1" })),
      startActiveTurnTracker,
      discoverAndAttachNewThreads: vi.fn(async () => undefined),
      refreshOpsDashboard: vi.fn(async () => undefined),
      logger: { debug: vi.fn() },
    };

    const syncMappedThreadsFromT3 = (
      DiscordT3Bridge.prototype as unknown as {
        syncMappedThreadsFromT3: () => Promise<void>;
      }
    ).syncMappedThreadsFromT3;

    await syncMappedThreadsFromT3.call(fakeBridge);

    expect(sendChunked).toHaveBeenCalledTimes(2);
    expect(sendChunked.mock.calls[0]![1]).toContain("vi si hubo novedades");
    expect(sendChunked.mock.calls[1]![1]).toBe("Sí, en este rato hubo cambios.");
    expect(sendChunked.mock.calls[1]![2]).toBeUndefined();
    expect(updateLastReadPosition).toHaveBeenCalledWith(binding.discordThreadId, 259);
    expect(startActiveTurnTracker).toHaveBeenCalledTimes(1);
  });
});
