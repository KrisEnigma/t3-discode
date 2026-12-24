import { Collection, MessageFlags, type Attachment } from "discord.js";
import { describe, expect, it } from "vitest";
import { formatExternalUserMessageForDiscord } from "../src/discord/bridge.js";
import {
  extractDiscordMessagePayload,
  type ForwardedSnapshotLike,
} from "../src/discord/forwarded-message.js";

function makeAttachment(id: string, name: string): Attachment {
  return {
    id,
    name,
    url: `https://cdn.discordapp.com/attachments/1/${id}/${name}`,
    size: 1024,
    contentType: "image/png",
  } as unknown as Attachment;
}

function makeFlags(bits: number) {
  return {
    has: (bit: number) => (bits & bit) !== 0,
  } as unknown as { has(bit: number): boolean };
}

describe("extractDiscordMessagePayload", () => {
  it("extracts text and attachments from a forwarded message with empty top-level content", () => {
    const att = makeAttachment("att-1", "screenshot.png");
    const snapshots = new Collection<string, ForwardedSnapshotLike>();
    snapshots.set("snap-1", {
      content: "Check this bug report from #general",
      attachments: new Collection([["att-1", att]]),
      embeds: [],
      components: [],
      flags: makeFlags(0),
    });

    const payload = extractDiscordMessagePayload({
      content: "",
      attachments: new Collection(),
      flags: makeFlags(0) as never,
      messageSnapshots: snapshots,
    });

    expect(payload.directContent).toBe("");
    expect(payload.forwardedText).toBe(
      "[Forwarded Discord message]\nCheck this bug report from #general",
    );
    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments[0]?.id).toBe("att-1");
    expect(payload.isVoiceMessage).toBe(false);
  });

  it("extracts text from Discord Components V2 (e.g. forwarded bot messages) and embeds", () => {
    const snapshots = new Collection<string, ForwardedSnapshotLike>();
    snapshots.set("snap-2", {
      content: "",
      attachments: new Collection(),
      components: [
        {
          type: 17,
          components: [{ type: 10, content: "Build passed on macOS 15" }],
        },
      ],
      embeds: [
        {
          title: "Release v1.4.2",
          description: "All 5 packages uploaded",
        },
      ],
      flags: makeFlags(0),
    });

    const payload = extractDiscordMessagePayload({
      content: "FYI",
      attachments: new Collection(),
      flags: makeFlags(0) as never,
      messageSnapshots: snapshots,
    });

    expect(payload.directContent).toBe("FYI");
    expect(payload.forwardedText).toContain("Build passed on macOS 15");
    expect(payload.forwardedText).toContain("**Release v1.4.2**");
    expect(payload.forwardedText).toContain("All 5 packages uploaded");
  });

  it("preserves voice-message flag and deduplicates attachments across snapshots", () => {
    const voice = makeAttachment("voice-1", "voice-message.ogg");
    const snapshots = new Collection<string, ForwardedSnapshotLike>();
    snapshots.set("snap-3", {
      content: "",
      attachments: new Collection([["voice-1", voice]]),
      flags: makeFlags(MessageFlags.IsVoiceMessage),
    });

    const payload = extractDiscordMessagePayload({
      content: "",
      attachments: new Collection([["voice-1", voice]]),
      flags: makeFlags(0) as never,
      messageSnapshots: snapshots,
    });

    expect(payload.attachments).toHaveLength(1);
    expect(payload.isVoiceMessage).toBe(true);
  });
});

describe("formatExternalUserMessageForDiscord", () => {
  it("mirrors thread-to-thread agent messages even though creationSource is mcp", () => {
    const out = formatExternalUserMessageForDiscord(
      {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: "b8b9343c-0808-402f-96d2-c3f15adb3a89",
      },
      "Kris pidió pasarte este trabajo para que lo sigas aquí.",
      (id) => (id === "b8b9343c-0808-402f-96d2-c3f15adb3a89" ? "1585053399429419290" : undefined),
    );
    expect(out).toBe(
      "🔗 **Message from <#1585053399429419290>:**\n\nKris pidió pasarte este trabajo para que lo sigas aquí.",
    );
  });

  it("still suppresses t3-discode's own MCP user messages (no senderThreadId, not agent)", () => {
    const out = formatExternalUserMessageForDiscord(
      {
        createdBy: "user",
        creationSource: "mcp",
      },
      "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\n\nhello",
    );
    expect(out).toBeUndefined();
  });

  it("mirrors normal T3 Code UI user messages", () => {
    const out = formatExternalUserMessageForDiscord(
      {
        createdBy: "user",
        creationSource: "web",
      },
      "dale",
    );
    expect(out).toBe("💬 **You (from T3 Code):**\n> dale");
  });
});
