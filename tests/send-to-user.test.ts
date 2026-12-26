import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge, extractTraceItems } from "../src/discord/bridge.js";
import { extractSentToUser } from "../src/discord/send-to-user.js";

const DRAFT = 'Draft for Ana:\n\n```\nHi "Ana", see you ñ\n```';
const raw = (message: string) =>
  JSON.stringify({
    toolName: "mcp__t3-code__send_to_user",
    input: { message },
    output: { structuredContent: { sentMessage: message, message: "Shown to the user." } },
  });
const call = (text: string, extra = {}) => ({
  position: 5,
  itemId: "sent-1",
  type: "dynamic_tool",
  status: "completed",
  text,
  ...extra,
});

describe("send_to_user", () => {
  it("reads the message, whole or cut", () => {
    expect(extractSentToUser(call(raw(DRAFT)))).toEqual({ text: DRAFT, cut: false });
    const text = raw(DRAFT);
    // Item cut after the input: the message is still whole
    expect(
      extractSentToUser(call(text.slice(0, text.indexOf('"output"') + 20), { textTruncated: true })),
    ).toEqual({ text: DRAFT, cut: false });
    for (let end = text.indexOf("Draft"); end < text.indexOf('"output"') - 3; end++) {
      const cut = extractSentToUser(call(text.slice(0, end), { textTruncated: true }));
      expect(DRAFT.startsWith(cut!.text)).toBe(true);
      expect(cut!.cut).toBe(true);
    }
  });

  it("ignores running calls and other tools that mention it", () => {
    expect(extractSentToUser(call(raw(DRAFT), { status: "running" }))).toBeUndefined();
    expect(
      extractSentToUser(call('{"toolName":"Read","output":"send_to_user","message":"x"}')),
    ).toBeUndefined();
  });

  it("is posted as text between tool groups, even right before the final reply", () => {
    const tool = { position: 4, itemId: "t", type: "dynamic_tool", status: "completed", text: '{"toolName":"Read"}' };
    const reply = { position: 6, itemId: "a", type: "assistant_message", status: "completed", text: "Send it?" };
    const items = extractTraceItems({ items: [tool, call(raw(DRAFT)), reply] }, 0);
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ key: "sent-1", chunks: [DRAFT], renderStyle: "plain", completed: true });
  });

  it("is delivered before the reply when background sync picks up a finished turn", async () => {
    const long = `${"word ".repeat(200)}end`;
    const reply = { position: 6, itemId: "a", type: "assistant_message", status: "completed", text: "Send it?" };
    const thread = { title: "T", status: "completed" };
    const sent: string[] = [];
    const bridge = Object.assign(Object.create(DiscordT3Bridge.prototype), {
      client: { isReady: () => true },
      t3: {
        readThread: vi.fn(async ({ view }: { view: string }) => ({
          thread,
          items:
            view === "activity"
              ? [call(raw(long).slice(0, 500), { textTruncated: true, nextTextOffset: 500 }), reply]
              : [reply],
        })),
        readFullItemText: vi.fn(async () => raw(long)),
      },
      store: {
        listThreadBindings: () => [
          { discordThreadId: "d-1", t3ThreadId: "t-1", lastReadPosition: 3, baseTitle: "T", currentStatus: "idle" },
        ],
        updateLastReadPosition: vi.fn(),
      },
      logger: { debug: vi.fn(), warn: vi.fn() },
      activeTurns: new Map(),
      syncLocks: new Map(),
      getDiscordThreadChannel: vi.fn(async () => ({ send: vi.fn() })),
      sendChunked: vi.fn(async (_ch: unknown, text: string) => void sent.push(text)),
      clearStatusMessage: vi.fn(),
      discoverAndAttachNewThreads: vi.fn(),
      refreshOpsDashboard: vi.fn(),
    });
    await bridge.syncMappedThreadsFromT3();
    expect(sent).toEqual([long, "Send it?"]);
  });
});
