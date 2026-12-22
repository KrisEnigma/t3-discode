import { ChannelType, MessageFlags } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge } from "../src/discord/bridge.js";
import type { ChannelProjectBinding, ThreadBinding } from "../src/state/store.js";

describe("DiscordT3Bridge.discoverAndAttachNewThreads", () => {
  it("auto-attaches newly created unmapped threads and skips older or already-bound ones", async () => {
    const futureIso = new Date(Date.now() + 60_000).toISOString();
    const pastIso = new Date(Date.now() - 60_000).toISOString();

    const channelBinding: ChannelProjectBinding = {
      discordChannelId: "chan-1",
      t3ProjectId: "proj-1",
      t3ProjectTitle: "My Project",
      updatedAt: new Date(Date.now() - 10_000).toISOString(),
    };

    const existingBinding: ThreadBinding = {
      discordThreadId: "d-existing",
      discordChannelId: "chan-1",
      t3ThreadId: "t-existing",
      baseTitle: "Existing",
      lastReadPosition: 0,
      createdByUserId: "user-1",
      createdAt: pastIso,
      updatedAt: pastIso,
    };

    const boundThreads = new Map<string, ThreadBinding>([[existingBinding.t3ThreadId, existingBinding]]);

    const mockStore = {
      listChannelProjects: () => [channelBinding],
      getThreadByT3Id: (id: string) => boundThreads.get(id),
      bindThread: vi.fn(async (input: Omit<ThreadBinding, "createdAt" | "updatedAt">) => {
        const record: ThreadBinding = {
          ...input,
          createdAt: futureIso,
          updatedAt: futureIso,
        };
        boundThreads.set(record.t3ThreadId, record);
        return record;
      }),
    };

    const mockDiscordThread = {
      id: "d-new-1",
      send: vi.fn(async () => undefined),
      members: { add: vi.fn(async () => undefined) },
    };

    const mockChannel = {
      id: "chan-1",
      type: ChannelType.GuildText,
      threads: {
        create: vi.fn(async () => mockDiscordThread),
      },
    };

    const mockClient = {
      isReady: () => true,
      channels: {
        fetch: vi.fn(async () => mockChannel),
      },
    };

    const mockT3 = {
      listThreads: vi.fn(async () => [
        { threadId: "t-existing", projectId: "proj-1", createdAt: futureIso },
        { threadId: "t-old", projectId: "proj-1", createdAt: pastIso },
        { threadId: "t-new", projectId: "proj-1", createdAt: futureIso },
      ]),
      readThread: vi.fn(async () => ({
        thread: { threadId: "t-new", title: "Task Thread", status: "completed" },
        items: [],
      })),
      configureThread: vi.fn(async () => ({})),
    };

    const mockLogger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    const bridge = new DiscordT3Bridge(
      { discordToken: "tok", discordClientId: "cid", allowedUserIds: new Set(["user-1"]) } as never,
      mockT3 as never,
      mockStore as never,
      mockLogger as never,
    );

    // Replace Discord.js client with our mock
    (bridge as unknown as { client: typeof mockClient }).client = mockClient;

    await bridge.discoverAndAttachNewThreads();

    expect(mockChannel.threads.create).toHaveBeenCalledTimes(1);
    // Adding a member via the API or an edit produces a ping/notification, so silent
    // threads mention the user in the suppressed starter message to auto-join them.
    expect(mockDiscordThread.members.add).not.toHaveBeenCalled();
    expect(mockDiscordThread.send).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining("<@user-1>"),
        flags: MessageFlags.SuppressNotifications,
      }),
    );
    expect(mockStore.bindThread).toHaveBeenCalledTimes(1);
    expect(mockStore.bindThread).toHaveBeenCalledWith(
      expect.objectContaining({
        t3ThreadId: "t-new",
        discordChannelId: "chan-1",
        createdByUserId: "auto",
        silent: true,
      }),
    );

    // Calling again should not re-attach
    await bridge.discoverAndAttachNewThreads();
    expect(mockChannel.threads.create).toHaveBeenCalledTimes(1);
  });

  it("skips auto-attaching while a /new launch is in flight to prevent duplicate Discord threads", async () => {
    const futureIso = new Date(Date.now() + 60_000).toISOString();
    const channelBinding: ChannelProjectBinding = {
      discordChannelId: "chan-1",
      t3ProjectId: "proj-1",
      t3ProjectTitle: "My Project",
      updatedAt: new Date(Date.now() - 10_000).toISOString(),
    };

    const mockStore = {
      listChannelProjects: () => [channelBinding],
      getThreadByT3Id: () => undefined,
      bindThread: vi.fn(),
    };

    const mockChannel = {
      id: "chan-1",
      type: ChannelType.GuildText,
      threads: { create: vi.fn() },
    };

    const mockClient = {
      isReady: () => true,
      channels: { fetch: vi.fn(async () => mockChannel) },
    };

    const mockT3 = {
      listThreads: vi.fn(async () => [
        { threadId: "t-launching", projectId: "proj-1", createdAt: futureIso },
      ]),
    };

    const mockLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const bridge = new DiscordT3Bridge(
      { discordToken: "tok", discordClientId: "cid", allowedUserIds: new Set(["user-1"]) } as never,
      mockT3 as never,
      mockStore as never,
      mockLogger as never,
    );
    (bridge as unknown as { client: typeof mockClient }).client = mockClient;
    (bridge as unknown as { activeLaunches: number }).activeLaunches = 1;

    await bridge.discoverAndAttachNewThreads();
    expect(mockT3.listThreads).not.toHaveBeenCalled();
    expect(mockChannel.threads.create).not.toHaveBeenCalled();
  });
});
