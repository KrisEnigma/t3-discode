import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChannelType, MessageFlags } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge } from "../src/discord/bridge.js";
import { buildDiscordThreadName, stripThreadStatusPrefix } from "../src/discord/markdown.js";
import {
  buildCompletedTurnActionRow,
  buildDashboardRefreshRow,
  buildQuickQueueModal,
  buildStopButtonRow,
} from "../src/discord/new-thread-picker.js";
import {
  buildOpsDashboardEmbed,
  formatMachineMetrics,
  formatOpsInboxAlert,
  formatProjectChannelName,
  shouldSuppressOpsInboxNotification,
} from "../src/discord/ops.js";

describe("OPS helpers, thread status prefixes, and mobile action rows", () => {
  it("formats project titles into emoji-prefixed channel names", () => {
    expect(formatProjectChannelName("No project")).toBe("⚡・scratchpad");
    expect(formatProjectChannelName("Webshop")).toBe("📦・webshop");
    expect(formatProjectChannelName("Discord Bot")).toBe("🤖・discord-bot");
    expect(formatProjectChannelName("PixelGame")).toBe("🎮・pixelgame");
    expect(formatProjectChannelName("Tools")).toBe("🛠️・tools");
    expect(formatProjectChannelName("Random Thing")).toBe("📁・random-thing");
  });

  it("omits non-failure status emoji prefixes from thread names while keeping ❌ on failure", () => {
    const working = buildDiscordThreadName({
      title: "🔄 Fix deploy",
      model: "gemini-4-neon",
      effort: "medium",
      status: "working",
    });
    expect(working).toBe("Fix deploy [gemini-4-neon · medium]");

    const transitioned = buildDiscordThreadName({
      title: working.replace(/ \[.*\]$/, ""),
      model: "gemini-4-neon",
      effort: "medium",
      status: "idle",
    });
    expect(transitioned).toBe("Fix deploy [gemini-4-neon · medium]");

    const failed = buildDiscordThreadName({
      title: "Fix deploy",
      model: "gemini-4-neon",
      effort: "medium",
      status: "failed",
    });
    expect(failed).toBe("❌ Fix deploy [gemini-4-neon · medium]");
    expect(stripThreadStatusPrefix("⏳ Waiting task")).toBe("Waiting task");
  });

  it("builds mobile-friendly action buttons for completed and active turns", () => {
    const doneRow = buildCompletedTurnActionRow("12345");
    expect(doneRow.components).toHaveLength(3);

    const stopRow = buildStopButtonRow("12345");
    expect(stopRow.components).toHaveLength(2); // Stop + Queue

    const modal = buildQuickQueueModal("12345");
    expect(modal.data.custom_id).toBe("t3_th_qsub:12345");

    const dashRow = buildDashboardRefreshRow();
    expect(dashRow.components).toHaveLength(1);
  });

  it("renders the OPS dashboard embed with machines, active/waiting threads, and stable fingerprint", () => {
    const baseInput = {
      environments: [
        {
          label: "Server (Local)",
          isLocal: true,
          reachable: true,
          statusText: "online",
          read: { machine: { cpuPercent: 18, memoryUsedPercent: 42, activeRuns: 1 } },
        },
        {
          label: "laptop",
          reachable: false,
          statusText: "offline",
        },
      ],
      threads: [
        {
          discordThreadId: "111",
          discordChannelId: "222",
          t3ThreadId: "t1",
          t3ProjectTitle: "T3 Discode",
          environmentLabel: "server",
          baseTitle: "Ops dashboard",
          currentModel: "gemini-4-neon",
          currentStatus: "working" as const,
          lastReadPosition: 5,
          createdByUserId: "u1",
          createdAt: "2026-12-18T00:00:00.000Z",
          updatedAt: "2026-12-18T03:00:00.000Z",
        },
      ],
      activeT3ThreadIds: new Set(["t1"]),
    };

    const a = buildOpsDashboardEmbed({ ...baseInput, updatedAt: new Date("2026-12-18T03:00:00.000Z") });
    const b = buildOpsDashboardEmbed({ ...baseInput, updatedAt: new Date("2026-12-18T03:05:00.000Z") });
    expect(a.fingerprint).toBe(b.fingerprint);

    const fields = a.embed.data.fields ?? [];
    expect(fields[0]?.value).toContain("Server (Local)");
    expect(fields[0]?.value).toContain("CPU 18%");
    expect(fields[0]?.value).toContain("🔴 **laptop**");
    expect(fields[1]?.value).toContain("<#111>");
  });

  it("formats OPS inbox alerts cleanly with mentions on actionable items", () => {
    const approval = formatOpsInboxAlert({
      kind: "approval",
      title: "Approval required in T3 Code",
      detail: "Run deploy script",
      discordThreadId: "999",
      projectTitle: "Webshop",
      environmentLabel: "server",
      mentionUserId: "1234",
    });
    expect(approval).toContain("🔐 <@1234> **Approval required in T3 Code**");
    expect(approval).toContain("<#999>");

    const done = formatOpsInboxAlert({
      kind: "completed",
      title: "Turn finished (45s)",
      discordThreadId: "999",
      mentionUserId: "1234",
    });
    expect(done).toContain("✅ **Turn finished (45s)**");
    expect(done).not.toContain("<@1234>");
  });

  it("suppresses OPS inbox push notifications for thread-mirrored alerts and env_up, keeping env_down loud", () => {
    expect(
      shouldSuppressOpsInboxNotification({
        kind: "completed",
        title: "Turn finished (45s)",
        discordThreadId: "999",
      }),
    ).toBe(true);
    expect(
      shouldSuppressOpsInboxNotification({
        kind: "failed",
        title: "Agent turn failed",
        discordThreadId: "999",
        mentionUserId: "1234",
      }),
    ).toBe(true);
    expect(
      shouldSuppressOpsInboxNotification({
        kind: "approval",
        title: "Approval required in T3 Code",
        discordThreadId: "999",
        mentionUserId: "1234",
      }),
    ).toBe(true);
    expect(
      shouldSuppressOpsInboxNotification({
        kind: "question",
        title: "Agent is waiting for your input",
        discordThreadId: "999",
        mentionUserId: "1234",
      }),
    ).toBe(true);
    expect(
      shouldSuppressOpsInboxNotification({
        kind: "env_up",
        title: 'Environment "laptop" is back online',
      }),
    ).toBe(true);
    expect(
      shouldSuppressOpsInboxNotification({
        kind: "env_down",
        title: 'Environment "laptop" went unreachable',
      }),
    ).toBe(false);
  });

  it("splits a mixed reply around media embeds so the preview stays exactly where it was written", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-media-"));
    const imgPath = path.join(tmpDir, "preview.png");
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const sent: Array<Record<string, unknown>> = [];
    const fakeChannel = {
      send: vi.fn(async (payload: Record<string, unknown>) => {
        sent.push(payload);
      }),
    };
    const sendChunked = (DiscordT3Bridge.prototype as unknown as {
      sendChunked: (
        channel: typeof fakeChannel,
        text: string,
        components?: unknown[],
        opts?: { suppressNotifications?: boolean },
      ) => Promise<void>;
    }).sendChunked;

    try {
      await sendChunked.call(
        { loadMediaFile: (DiscordT3Bridge.prototype as unknown as { loadMediaFile: unknown }).loadMediaFile },
        fakeChannel,
        `Here is the preview:\n\n![chart](${imgPath})\n\n<https://example.com/doc>`,
      );

      expect(sent.length).toBe(3);
      expect(sent[0]?.content).toBe("Here is the preview:");
      expect(sent[0]?.files).toBeUndefined();
      expect(sent[0]?.flags).toBeUndefined();
      expect(sent[1]?.files).toMatchObject([{ attachment: imgPath, name: "preview.png" }]);
      expect(sent[1]?.flags).toBe(MessageFlags.SuppressNotifications);
      expect(sent[1]?.content).toBeUndefined();
      expect(sent[2]?.content).toBe("<https://example.com/doc>");
      expect(sent[2]?.files).toBeUndefined();
      expect(sent[2]?.flags).toBe(MessageFlags.SuppressNotifications);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("only notifies on the first chunk of a long response in sendChunked", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const fakeChannel = {
      send: vi.fn(async (payload: Record<string, unknown>) => {
        sent.push(payload);
      }),
    };

    const longText = `${"a".repeat(1500)}\n\n${"b".repeat(1500)}\n\n${"c".repeat(1500)}`;
    const sendChunked = (DiscordT3Bridge.prototype as unknown as {
      sendChunked: (
        channel: typeof fakeChannel,
        text: string,
        components?: unknown[],
        opts?: { suppressNotifications?: boolean },
      ) => Promise<void>;
    }).sendChunked;

    await sendChunked.call({}, fakeChannel, longText);
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(sent[0]?.flags).toBeUndefined();
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i]?.flags).toBe(MessageFlags.SuppressNotifications);
    }

    sent.length = 0;
    await sendChunked.call({}, fakeChannel, longText, undefined, { suppressNotifications: true });
    expect(sent.length).toBeGreaterThanOrEqual(3);
    for (const payload of sent) {
      expect(payload.flags).toBe(MessageFlags.SuppressNotifications);
    }
  });

  it("keeps one OPS inbox message per thread by editing in place, silently without duplicate pings", async () => {
    const edit = vi.fn(async () => undefined);
    const send = vi.fn(async () => ({ id: "inbox-msg-1" }));
    const fetchMessage = vi.fn(async (id: string) => (id === "inbox-msg-1" ? { id, edit } : null));
    const threadMeta: Record<string, { inboxMessageId?: string }> = { "999": {} };
    const setInboxMessageId = vi.fn(async (threadId: string, msgId: string | undefined) => {
      if (threadMeta[threadId]) threadMeta[threadId]!.inboxMessageId = msgId;
    });

    const fakeBridge = {
      store: {
        getOpsChannels: () => ({ inboxChannelId: "123456789012345679" }),
        getThreadByDiscordId: (id: string) => threadMeta[id],
        setInboxMessageId,
      },
      client: {
        isReady: () => true,
        channels: {
          fetch: vi.fn(async () => ({
            type: ChannelType.GuildText,
            send,
            messages: { fetch: fetchMessage },
          })),
        },
      },
      logger: { debug: vi.fn() },
    };

    const postOpsInboxAlert = (DiscordT3Bridge.prototype as unknown as {
      postOpsInboxAlert: (alert: {
        kind: "completed" | "failed" | "env_down";
        title: string;
        discordThreadId?: string;
        mentionUserId?: string;
      }) => Promise<void>;
    }).postOpsInboxAlert;

    // First alert for thread 999 creates one silent message and stores its ID
    await postOpsInboxAlert.call(fakeBridge, {
      kind: "completed",
      title: "Turn finished (30s)",
      discordThreadId: "999",
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        flags: MessageFlags.SuppressNotifications,
        allowedMentions: { parse: [] },
      }),
    );
    expect(setInboxMessageId).toHaveBeenCalledWith("999", "inbox-msg-1");

    // Second alert for the same thread edits the existing message instead of posting a new one
    await postOpsInboxAlert.call(fakeBridge, {
      kind: "failed",
      title: "Agent turn failed",
      discordThreadId: "999",
      mentionUserId: "1234",
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: expect.stringContaining("Agent turn failed"),
        allowedMentions: { parse: [] },
      }),
    );

    // Standalone env_down alert (no threadId) still posts loudly
    await postOpsInboxAlert.call(fakeBridge, {
      kind: "env_down",
      title: 'Environment "laptop" went unreachable',
    });
    expect(send).toHaveBeenCalledTimes(2);
    const lastPayload = (send.mock.calls.at(-1) as unknown[] | undefined)?.[0] as
      | Record<string, unknown>
      | undefined;
    expect(lastPayload?.flags).toBeUndefined();
    expect(lastPayload?.allowedMentions).toBeUndefined();
  });

  it("formats T3 Code 0.1.18 machine metrics including CPU, RAM from GB, disk free, and pressure warnings", () => {
    expect(
      formatMachineMetrics({
        machine: {
          cpuUsedPercent: 7,
          memoryAvailableGb: 19.3,
          memoryTotalGb: 25.1,
          diskFreeGb: 59.1,
          pressure: { memory: "none", cpu: "none", io: "none", disk: "none" },
        },
      }),
    ).toBe(" · CPU 7% · RAM 23% · 59GB free");

    expect(
      formatMachineMetrics({
        machine: {
          cpuUsedPercent: 85,
          memoryAvailableGb: 1.5,
          memoryTotalGb: 16,
          diskFreeGb: 4.2,
          pressure: { memory: "high", cpu: "none", io: "none", disk: "moderate" },
        },
      }),
    ).toBe(" · CPU 85% · RAM 91% · 4GB free · ⚠️ memory:high, disk:moderate");
  });
});
