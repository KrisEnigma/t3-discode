import { ChannelType } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge } from "../src/discord/bridge.js";

const base = BigInt(Date.now() - 60_000 - 1420070400000) << 22n;
const id = (n: number) => String(base + BigInt(n));

function message(n: number, opts: { user?: string; bot?: boolean; reacted?: boolean } = {}) {
  return {
    id: id(n),
    guildId: "g",
    author: { id: opts.user ?? "kris", bot: opts.bot ?? false },
    reactions: { cache: [{ me: opts.reacted ?? false }] },
  };
}

function setup(cursor: string | undefined, channels: Array<ReturnType<typeof message>[]>) {
  const state = { cursor };
  const handled: string[] = [];
  const fakes = channels.map((messages, i) => ({
    id: `c${i}`,
    type: ChannelType.GuildText,
    lastMessageId: messages.at(-1)?.id,
    messages: {
      fetch: vi.fn(async ({ after, limit }: { after: string; limit: number }) => {
        const page = messages.filter((m) => BigInt(m.id) > BigInt(after)).slice(0, limit);
        return new Map(page.reverse().map((m) => [m.id, m]));
      }),
    },
  }));
  const [text, ...threads] = fakes;
  const guild = {
    channels: {
      fetch: async () => new Map([["c0", text]]),
      fetchActiveThreads: async () => ({ threads: new Map(threads.map((t) => [t.id, t])) }),
    },
  };
  const bridge = Object.assign(Object.create(DiscordT3Bridge.prototype), {
    config: { discordGuildId: "g", allowedUserIds: new Set(["kris"]) },
    client: { guilds: { fetch: async () => guild } },
    store: {
      getLastDiscordMessageId: () => state.cursor,
      advanceLastDiscordMessageId: async (next: string) => {
        if (BigInt(next) > BigInt(state.cursor ?? 0)) state.cursor = next;
      },
    },
    logger: { info: vi.fn(), warn: vi.fn() },
    takenMessageIds: new Set(),
    messageCatchUp: Promise.resolve(),
    handleMessageCreate: vi.fn(async (m: { id: string }) => void handled.push(m.id)),
  });
  return { bridge, fakes, handled, state };
}

describe("messages sent while the bot was offline", () => {
  it("handles them once, oldest first, before live ones", async () => {
    const { bridge, fakes, handled, state } = setup(id(1), [
      [message(1), message(5)],
      [message(2, { bot: true }), message(3), message(4, { reacted: true }), message(6, { user: "x" })],
      [message(0)],
    ]);
    bridge.startMessageCatchUp();
    // Arrives live during the catch-up, one of them also found by it
    await Promise.all([bridge.receiveLiveMessage(message(7)), bridge.receiveLiveMessage(message(5))]);
    expect(handled).toEqual([id(3), id(5), id(7)]);
    expect(state.cursor).toBe(id(7));
    expect(fakes[2]!.messages.fetch).not.toHaveBeenCalled();

    bridge.startMessageCatchUp();
    await bridge.messageCatchUp;
    expect(handled).toHaveLength(3);
  });

  it("reads past the first page", async () => {
    const { bridge, handled } = setup(id(0), [Array.from({ length: 150 }, (_, i) => message(i + 1))]);
    bridge.startMessageCatchUp();
    await bridge.messageCatchUp;
    expect(handled).toEqual(Array.from({ length: 150 }, (_, i) => id(i + 1)));
  });

  it("starts from now on the first run and skips messages over a day old", async () => {
    const first = setup(undefined, [[message(1)]]);
    first.bridge.startMessageCatchUp();
    await first.bridge.messageCatchUp;
    expect(first.handled).toEqual([]);
    expect(BigInt(first.state.cursor!)).toBeGreaterThan(BigInt(id(1)));

    const old = { ...message(1), id: String(base - (BigInt(2 * 86_400_000) << 22n)) };
    const later = setup("1", [[old, message(2)]]);
    later.bridge.startMessageCatchUp();
    await later.bridge.messageCatchUp;
    expect(later.handled).toEqual([id(2)]);
  });

  it("still takes live messages when the check fails", async () => {
    const { bridge, handled } = setup(id(1), [[message(2)]]);
    bridge.client.guilds.fetch = async () => {
      throw new Error("down");
    };
    bridge.startMessageCatchUp();
    await bridge.receiveLiveMessage(message(3));
    expect(handled).toEqual([id(3)]);
  });
});
