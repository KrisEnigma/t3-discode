import { MessageFlags } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge, isThreadSilent } from "../src/discord/bridge.js";

const baseBinding = {
  discordThreadId: "d-1",
  discordChannelId: "c-1",
  t3ThreadId: "t-1",
  baseTitle: "Started in T3 Code",
  currentStatus: "idle" as const,
  lastReadPosition: 0,
  createdByUserId: "auto",
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
};

describe("silent auto-discovered threads", () => {
  it("treats auto-discovered legacy bindings as silent until explicitly engaged", () => {
    expect(isThreadSilent(baseBinding)).toBe(true);
    expect(isThreadSilent({ ...baseBinding, silent: true })).toBe(true);
    expect(isThreadSilent({ ...baseBinding, silent: false })).toBe(false);
    expect(isThreadSilent({ ...baseBinding, createdByUserId: "user-1" })).toBe(false);
  });

  it("sends every chunk silently and suppresses mentions when suppressNotifications is set", async () => {
    const sent: Array<{ content?: string; flags?: number; allowedMentions?: unknown }> = [];
    const channel = {
      send: vi.fn(async (payload: { content?: string; flags?: number; allowedMentions?: unknown }) => {
        sent.push(payload);
        return { id: `m-${sent.length}` };
      }),
    };
    const sendChunked = (DiscordT3Bridge.prototype as unknown as {
      sendChunked: (
        channel: typeof channel,
        text: string,
        components?: undefined,
        opts?: { suppressNotifications?: boolean; replyToMessageId?: string },
      ) => Promise<unknown>;
    }).sendChunked;

    await sendChunked.call({}, channel, "Hola <@123>", undefined, {
      suppressNotifications: true,
      replyToMessageId: "u-msg",
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.flags).toBe(MessageFlags.SuppressNotifications);
    expect(sent[0]?.allowedMentions).toEqual({ repliedUser: false, parse: [] });
  });

  it("sends mirrored assistant replies silently for silent bindings and loudly once engaged", async () => {
    const sendAssistantItemsByRun = (DiscordT3Bridge.prototype as unknown as {
      sendAssistantItemsByRun: (
        binding: typeof baseBinding,
        channel: { send: (payload: Record<string, unknown>) => Promise<unknown> },
        items: Array<{ position: number; text: string; raw: Record<string, unknown> }>,
      ) => Promise<void>;
    }).sendAssistantItemsByRun;

    const items = [
      {
        position: 2,
        text: "Respuesta sincronizada",
        raw: { itemId: "a-2", position: 2, type: "assistant_message", text: "Respuesta sincronizada" },
      },
    ];

    const silentPayloads: Array<Record<string, unknown>> = [];
    const silentChannel = {
      send: vi.fn(async (payload: Record<string, unknown>) => {
        silentPayloads.push(payload);
        return { id: `m-${silentPayloads.length}` };
      }),
    };
    await sendAssistantItemsByRun.call(
      { sendChunked: (DiscordT3Bridge.prototype as unknown as { sendChunked: unknown }).sendChunked },
      { ...baseBinding, silent: true },
      silentChannel,
      items,
    );
    expect(silentPayloads[0]?.flags).toBe(MessageFlags.SuppressNotifications);
    expect(silentPayloads[0]?.allowedMentions).toEqual({ parse: [] });

    const loudPayloads: Array<Record<string, unknown>> = [];
    const loudChannel = {
      send: vi.fn(async (payload: Record<string, unknown>) => {
        loudPayloads.push(payload);
        return { id: `m-${loudPayloads.length}` };
      }),
    };
    await sendAssistantItemsByRun.call(
      { sendChunked: (DiscordT3Bridge.prototype as unknown as { sendChunked: unknown }).sendChunked },
      { ...baseBinding, silent: false },
      loudChannel,
      items,
    );
    expect(loudPayloads[0]?.flags).toBeUndefined();
  });

  it("marks a silent thread engaged and persists it when the user writes from Discord", async () => {
    const binding = { ...baseBinding };
    const setThreadSilent = vi.fn(async () => undefined);
    const markThreadEngaged = (
      DiscordT3Bridge.prototype as unknown as {
        markThreadEngaged: (binding: typeof binding) => Promise<void>;
      }
    ).markThreadEngaged;

    await markThreadEngaged.call({ store: { setThreadSilent } }, binding);

    expect(setThreadSilent).toHaveBeenCalledWith("d-1", false);
    expect(binding.silent).toBe(false);
    expect(isThreadSilent(binding)).toBe(false);
  });
});
