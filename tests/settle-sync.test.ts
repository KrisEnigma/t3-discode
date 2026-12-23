import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge } from "../src/discord/bridge.js";

function setup(setArchived = vi.fn(async () => {})) {
  const binding = {
    discordThreadId: "d-1",
    t3ThreadId: "t-1",
    lastReadPosition: 3,
    baseTitle: "Fix login",
    closedForSettle: undefined as string | undefined,
  };
  const thread: Record<string, unknown> = { title: "Fix login", status: "completed" };
  const result: Record<string, unknown> = { thread, items: [], hasMore: false };
  const bridge = Object.assign(Object.create(DiscordT3Bridge.prototype), {
    client: {
      isReady: () => true,
      channels: { fetch: vi.fn(async () => ({ isThread: () => true, archived: false, setArchived })) },
    },
    t3: { readThread: vi.fn(async () => result) },
    store: {
      listThreadBindings: () => [binding],
      setClosedForSettle: vi.fn(async (_id: string, settle: string) => {
        binding.closedForSettle = settle;
      }),
    },
    logger: { debug: vi.fn(), warn: vi.fn() },
    activeTurns: new Map(),
    syncLocks: new Map(),
    discoverAndAttachNewThreads: vi.fn(),
    refreshOpsDashboard: vi.fn(),
  });
  return { thread, setArchived, sync: () => bridge.syncMappedThreadsFromT3() };
}

describe("settling in T3 Code", () => {
  it("closes the Discord thread once per settle", async () => {
    const { thread, setArchived, sync } = setup();
    await sync();
    expect(setArchived).not.toHaveBeenCalled();

    Object.assign(thread, { settled: true, settledAt: "2026-01-01T00:00:00Z" });
    await sync();
    await sync(); // Still settled: a thread the user opened again must stay open
    expect(setArchived).toHaveBeenCalledOnce();

    thread.settledAt = "2026-01-02T00:00:00Z";
    await sync();
    expect(setArchived).toHaveBeenCalledTimes(2);
  });

  it("does not close a thread whose agent is still working", async () => {
    const { thread, setArchived, sync } = setup();
    Object.assign(thread, { settled: true, settledAt: "2026-01-01T00:00:00Z", status: "running" });
    await sync();
    expect(setArchived).not.toHaveBeenCalled();
  });

  it("retries after a passing error, but not without permission", async () => {
    for (const [code, calls] of [[500, 2], [50013, 1]] as const) {
      const setArchived = vi.fn(async () => {
        throw Object.assign(new Error("no"), { code });
      });
      const { thread, sync } = setup(setArchived);
      Object.assign(thread, { settled: true, settledAt: "2026-01-01T00:00:00Z" });
      await sync();
      await sync();
      expect(setArchived).toHaveBeenCalledTimes(calls);
    }
  });
});
