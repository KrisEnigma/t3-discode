import { describe, expect, it, vi } from "vitest";
import {
  CoalescedThreadRenamer,
  DiscordT3Bridge,
  type RenamableThreadChannel,
} from "../src/discord/bridge.js";

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("CoalescedThreadRenamer", () => {
  it("returns immediately without blocking on slow/rate-limited setName calls and coalesces intermediate renames", async () => {
    let releaseFirst!: () => void;
    const calls: string[] = [];

    const channel: RenamableThreadChannel = {
      id: "thread-1",
      name: "🔄 Demo",
      setName: vi.fn(async (nextName: string) => {
        calls.push(nextName);
        if (calls.length === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        channel.name = nextName;
      }),
    };

    const renamer = new CoalescedThreadRenamer();

    // First rename starts immediately and blocks on simulated Discord 10-minute rate limit
    renamer.schedule(channel, "✅ Demo");
    expect(calls).toEqual(["✅ Demo"]);

    // Subsequent renames while first is in flight are coalesced (latest wins)
    renamer.schedule(channel, "🔄 Demo");
    renamer.schedule(channel, "⏳ Demo");
    renamer.schedule(channel, "❌ Demo");
    expect(calls).toEqual(["✅ Demo"]);

    releaseFirst();
    await flushMicrotasks();

    expect(calls).toEqual(["✅ Demo", "❌ Demo"]);
    expect(channel.name).toBe("❌ Demo");
  });

  it("skips redundant rename when latest desired name matches channel name after in-flight rename finishes", async () => {
    let releaseFirst!: () => void;
    const calls: string[] = [];

    const channel: RenamableThreadChannel = {
      id: "thread-2",
      name: "🔄 Demo",
      setName: vi.fn(async (nextName: string) => {
        calls.push(nextName);
        if (calls.length === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        channel.name = nextName;
      }),
    };

    const renamer = new CoalescedThreadRenamer();
    renamer.schedule(channel, "✅ Demo");
    renamer.schedule(channel, "🔄 Demo");
    renamer.schedule(channel, "✅ Demo");

    releaseFirst();
    await flushMicrotasks();

    expect(calls).toEqual(["✅ Demo"]);
    expect(channel.name).toBe("✅ Demo");
  });

  it("reports errors without wedging subsequent renames", async () => {
    const onError = vi.fn();
    const calls: string[] = [];
    const channel: RenamableThreadChannel = {
      id: "thread-3",
      name: "Initial",
      setName: vi.fn(async (nextName: string) => {
        calls.push(nextName);
        if (calls.length === 1) {
          throw new Error("Discord 500");
        }
        channel.name = nextName;
      }),
    };

    const renamer = new CoalescedThreadRenamer(onError);
    renamer.schedule(channel, "First");
    await flushMicrotasks();
    expect(onError).toHaveBeenCalledTimes(1);

    renamer.schedule(channel, "Second");
    await flushMicrotasks();
    expect(calls).toEqual(["First", "Second"]);
    expect(channel.name).toBe("Second");
  });

  it("syncs an async-generated T3 thread title during pollActiveTurn before the first turn settles", async () => {
    const syncDiscordThreadName = vi.fn(async () => undefined);
    const refreshOpsDashboard = vi.fn(async () => undefined);
    const binding = {
      discordThreadId: "d-thread-1",
      discordChannelId: "d-chan-1",
      t3ThreadId: "t3-thread-1",
      baseTitle: "my long raw prompt that will be replaced",
      currentModel: "gemini-4-neon",
      currentEffort: "medium",
      currentStatus: "working" as const,
      lastReadPosition: -1,
      createdByUserId: "u-1",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const fakeThreadChannel = {
      id: "d-thread-1",
      name: "🔄 my long raw prompt that will be replaced [gemini-4-neon · medium]",
      sendTyping: vi.fn(async () => undefined),
    };
    const tracker = {
      t3ThreadId: binding.t3ThreadId,
      discordThreadId: binding.discordThreadId,
      startedAt: Date.now(),
      lastTypingAt: Date.now(),
      statusMessage: { edit: vi.fn(async () => undefined) },
      lastPreviewHash: "🟡 **Working…**",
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
      store: {
        getThreadByT3Id: () => binding,
      },
      withThreadLock: async (_id: string, fn: () => Promise<void>) => fn(),
      getDiscordThreadChannel: vi.fn(async () => fakeThreadChannel),
      t3: {
        readThread: vi.fn(async () => ({
          thread: {
            threadId: binding.t3ThreadId,
            title: "Fix notification duplicates",
            status: "running",
            model: "gemini-4-neon",
          },
          items: [],
        })),
      },
      syncDiscordThreadName,
      refreshOpsDashboard,
      syncThinkingHistory: vi.fn(async () => false),
      syncSecretRequests: vi.fn(async () => undefined),
      closeSecretCards: vi.fn(async () => undefined),
      logger: { debug: vi.fn() },
    };

    const pollActiveTurn = (DiscordT3Bridge.prototype as unknown as {
      pollActiveTurn: (t3ThreadId: string) => Promise<void>;
    }).pollActiveTurn;

    await pollActiveTurn.call(fakeBridge, binding.t3ThreadId);

    expect(syncDiscordThreadName).toHaveBeenCalledTimes(1);
    expect(syncDiscordThreadName).toHaveBeenCalledWith(binding, fakeThreadChannel, {
      title: "Fix notification duplicates",
      model: "gemini-4-neon",
      status: "working",
    });
    expect(refreshOpsDashboard).toHaveBeenCalledTimes(1);
  });

  it("updates waiting status, OPS inbox/dashboard, and avoids <@auto> mentions when pollActiveTurn detects pending input", async () => {
    const syncDiscordThreadName = vi.fn(async () => undefined);
    const postOpsInboxAlert = vi.fn(async () => undefined);
    const refreshOpsDashboard = vi.fn(async () => undefined);
    const send = vi.fn(async () => undefined);
    const binding = {
      discordThreadId: "d-thread-2",
      discordChannelId: "d-chan-1",
      t3ThreadId: "t3-thread-2",
      t3ProjectTitle: "T3 Discode",
      environmentLabel: "server",
      baseTitle: "Auto thread",
      currentModel: "gemini-4-neon",
      currentStatus: "working" as const,
      lastReadPosition: -1,
      createdByUserId: "auto",
      silent: false,
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const fakeThreadChannel = {
      id: "d-thread-2",
      name: "🔄 Auto thread [gemini-4-neon]",
      sendTyping: vi.fn(async () => undefined),
      send,
    };
    const tracker = {
      t3ThreadId: binding.t3ThreadId,
      discordThreadId: binding.discordThreadId,
      startedAt: Date.now(),
      lastTypingAt: Date.now(),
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
      config: { allowedUserIds: new Set(["1234000001"]) },
      activeTurns: new Map([[binding.t3ThreadId, tracker]]),
      store: {
        getThreadByT3Id: () => binding,
      },
      withThreadLock: async (_id: string, fn: () => Promise<void>) => fn(),
      getDiscordThreadChannel: vi.fn(async () => fakeThreadChannel),
      stopActiveTurnTracker: vi.fn(() => tracker),
      pauseActiveTurnTracker: vi.fn(() => tracker),
      clearStatusMessage: vi.fn(async () => undefined),
      notifyPendingQuestions: vi.fn(async () => false),
      resolveNotifyUserId: (
        DiscordT3Bridge.prototype as unknown as {
          resolveNotifyUserId: (b: typeof binding) => string | undefined;
        }
      ).resolveNotifyUserId,
      t3: {
        readThread: vi.fn(async () => ({
          thread: {
            threadId: binding.t3ThreadId,
            title: "Auto thread",
            status: "waiting",
            pendingRequestCount: 1,
            model: "gemini-4-neon",
          },
          items: [],
        })),
      },
      syncDiscordThreadName,
      postOpsInboxAlert,
      refreshOpsDashboard,
      syncThinkingHistory: vi.fn(async () => false),
      syncSecretRequests: vi.fn(async () => undefined),
      closeSecretCards: vi.fn(async () => undefined),
      logger: { debug: vi.fn() },
    };

    const pollActiveTurn = (DiscordT3Bridge.prototype as unknown as {
      pollActiveTurn: (t3ThreadId: string) => Promise<void>;
    }).pollActiveTurn;

    await pollActiveTurn.call(fakeBridge, binding.t3ThreadId);

    expect(syncDiscordThreadName).toHaveBeenCalledWith(binding, fakeThreadChannel, {
      status: "waiting",
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining("<@1234000001>"),
      }),
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.not.stringContaining("<@auto>"),
      }),
    );
    expect(postOpsInboxAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "approval",
        discordThreadId: binding.discordThreadId,
        mentionUserId: "1234000001",
      }),
    );
    expect(refreshOpsDashboard).toHaveBeenCalledWith(true);
  });

  it("defers flipping an idle thread icon to working until the turn has run >= 20s", async () => {
    const syncDiscordThreadName = vi.fn(async () => undefined);
    const refreshOpsDashboard = vi.fn(async () => undefined);
    const binding = {
      discordThreadId: "d-thread-3",
      discordChannelId: "d-chan-1",
      t3ThreadId: "t3-thread-3",
      baseTitle: "Quick follow-up",
      currentModel: "gemini-4-neon",
      currentStatus: "idle" as const,
      lastReadPosition: 10,
      createdByUserId: "u-1",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const fakeThreadChannel = {
      id: "d-thread-3",
      name: "✅ Quick follow-up [gemini-4-neon]",
      sendTyping: vi.fn(async () => undefined),
    };
    const tracker = {
      t3ThreadId: binding.t3ThreadId,
      discordThreadId: binding.discordThreadId,
      startedAt: Date.now() - 5_000, // only 5s elapsed
      lastTypingAt: Date.now(),
      statusMessage: { edit: vi.fn(async () => undefined) },
      lastPreviewHash: "🟡 **Working…**",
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
            title: "Quick follow-up",
            status: "running",
            model: "gemini-4-neon",
          },
          items: [],
        })),
      },
      syncDiscordThreadName,
      refreshOpsDashboard,
      syncThinkingHistory: vi.fn(async () => false),
      syncSecretRequests: vi.fn(async () => undefined),
      closeSecretCards: vi.fn(async () => undefined),
      logger: { debug: vi.fn() },
    };

    const pollActiveTurn = (
      DiscordT3Bridge.prototype as unknown as {
        pollActiveTurn: (t3ThreadId: string) => Promise<void>;
      }
    ).pollActiveTurn;

    // Short wait (5s): does NOT burn a rename flipping ✅ -> 🔄
    await pollActiveTurn.call(fakeBridge, binding.t3ThreadId);
    expect(syncDiscordThreadName).not.toHaveBeenCalled();

    // Longer wait (25s): flips ✅ -> 🔄
    tracker.startedAt = Date.now() - 25_000;
    await pollActiveTurn.call(fakeBridge, binding.t3ThreadId);
    expect(syncDiscordThreadName).toHaveBeenCalledWith(binding, fakeThreadChannel, {
      title: "Quick follow-up",
      model: "gemini-4-neon",
      status: "working",
    });
  });
});
