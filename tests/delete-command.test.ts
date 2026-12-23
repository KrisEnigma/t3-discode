import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge } from "../src/discord/bridge.js";

describe("/delete", () => {
  it("changes nothing and says why when the bot cannot delete threads", async () => {
    const organizeThread = vi.fn();
    const unbindThread = vi.fn();
    const bridge = Object.assign(Object.create(DiscordT3Bridge.prototype), {
      t3: { organizeThread },
      store: { getThreadByDiscordId: () => ({ t3ThreadId: "t", discordThreadId: "d" }), unbindThread },
    });
    const reply = vi.fn(async (_message: { content: string }) => undefined);
    await bridge.cmdDelete({
      channelId: "d",
      channel: { isThread: () => true, manageable: false },
      reply,
    });
    expect(reply.mock.calls[0]![0].content).toContain("Manage Threads");
    expect(organizeThread).not.toHaveBeenCalled();
    expect(unbindThread).not.toHaveBeenCalled();
  });
});
