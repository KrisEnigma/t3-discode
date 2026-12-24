import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Collection, MessageFlags, type Attachment } from "discord.js";
import { describe, expect, it } from "vitest";
import {
  buildLongReportAttachment,
  formatExternalUserMessageForDiscord,
  hasPreviewBrowserActivity,
} from "../src/discord/bridge.js";
import {
  buildCompletedTurnActionRow,
  buildStopButtonRow,
} from "../src/discord/new-thread-picker.js";
import {
  extractDiscordMessagePayload,
  formatDiscordReplyContext,
  type ForwardedSnapshotLike,
} from "../src/discord/forwarded-message.js";
import { StateStore } from "../src/state/store.js";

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

describe("formatDiscordReplyContext and forwarded jump link", () => {
  it("includes Discord jump link in forwarded message header when reference is present", () => {
    const snapshots = new Collection<string, ForwardedSnapshotLike>();
    snapshots.set("s1", {
      content: "Important bug details",
      attachments: new Collection(),
    });
    const payload = extractDiscordMessagePayload({
      content: "",
      attachments: new Collection(),
      flags: makeFlags(0) as never,
      reference: { guildId: "111", channelId: "222", messageId: "333" },
      messageSnapshots: snapshots,
    });
    expect(payload.forwardedText).toBe(
      "[Forwarded Discord message (https://discord.com/channels/111/222/333)]\nImportant bug details",
    );
  });

  it("quotes replied-to assistant messages without re-attaching bot files", () => {
    const botAtt = makeAttachment("bot-img", "chart.png");
    const ctx = formatDiscordReplyContext({
      author: { username: "KrisBot", bot: true },
      content: "Option 1: keep SQLite\nOption 2: move to JSON",
      attachments: new Collection([["bot-img", botAtt]]),
    });
    expect(ctx.replyBlock).toContain("[Replying to assistant]");
    expect(ctx.replyBlock).toContain("> Option 1: keep SQLite");
    expect(ctx.attachments).toHaveLength(0);
  });

  it("quotes replied-to human messages and keeps their attachments", () => {
    const userAtt = makeAttachment("u-img", "bug.png");
    const ctx = formatDiscordReplyContext({
      author: { username: "krisenigma", globalName: "Kris", bot: false },
      content: "Here is the broken layout",
      attachments: new Collection([["u-img", userAtt]]),
    });
    expect(ctx.replyBlock).toContain("[Replying to Kris]");
    expect(ctx.replyBlock).toContain("> Here is the broken layout");
    expect(ctx.attachments).toHaveLength(1);
  });
});

describe("buildLongReportAttachment", () => {
  it("leaves normal replies inline and converts >6000-char reports to preview + .md file", () => {
    expect(buildLongReportAttachment("Short reply")).toBeUndefined();

    const longBody = `# Audit Report v1.4\n\n${"Paragraph line with details.\n\n".repeat(300)}`;
    const result = buildLongReportAttachment(longBody);
    expect(result).toBeDefined();
    expect(result?.fileName).toBe("audit-report-v1-4.md");
    expect(result?.preview.length).toBeLessThan(1800);
    expect(result?.preview).toContain("Full report attached as `audit-report-v1-4.md`");
    expect(result?.buffer.toString("utf8")).toBe(longBody.trim());
  });
});

describe("StateStore persisted button refs", () => {
  it("persists subagentInspectRefs and pendingQuestionDrafts across reloads", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "t3-discode-buttons-"));
    const stateFile = path.join(dir, "state.json");
    try {
      const store = new StateStore(stateFile);
      await store.load();
      await store.setSubagentInspectRef("hash-1", {
        childThreadId: "child-1",
        parentDiscordChannelId: "chan-1",
        parentDiscordThreadId: "thread-1",
        taskDescription: "Run tests",
      });
      await store.setPendingQuestionDraft({
        id: "q-1",
        userId: "u-1",
        discordThreadId: "thread-1",
        t3ThreadId: "t3-1",
        requestId: "req-1",
        questionId: "q0",
        options: [{ label: "Yes", value: "yes" }],
        createdAt: 1234567890,
      });

      const reloaded = new StateStore(stateFile);
      await reloaded.load();
      expect(reloaded.listSubagentInspectRefs()).toHaveLength(1);
      expect(reloaded.listSubagentInspectRefs()[0]?.[1].childThreadId).toBe("child-1");
      expect(reloaded.listPendingQuestionDrafts()).toHaveLength(1);
      expect(reloaded.listPendingQuestionDrafts()[0]?.id).toBe("q-1");

      await reloaded.deletePendingQuestionDraft("q-1");
      expect(reloaded.listPendingQuestionDrafts()).toHaveLength(0);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Open Browser link button", () => {
  it("detects preview_* tool calls and adds an Open Browser link button", () => {
    expect(
      hasPreviewBrowserActivity({
        items: [{ position: 1, title: "read_file" }],
      }),
    ).toBe(false);
    expect(
      hasPreviewBrowserActivity({
        items: [
          {
            position: 2,
            type: "dynamic_tool",
            title: null as unknown as string,
            text: '{"toolName":"t3-code.preview_open","input":{"open":true,"url":"https://krisenigma.com/pro"}}',
          },
        ],
      }),
    ).toBe(true);
    expect(
      hasPreviewBrowserActivity(
        { items: [{ position: 2, title: "preview_open" }] },
        2,
      ),
    ).toBe(false);

    const url = "https://example.t3coderelay.com/threads/t1";
    const completed = buildCompletedTurnActionRow("disc-1", url).toJSON();
    expect(completed.components.some((c) => "url" in c && c.url === url)).toBe(true);

    const live = buildStopButtonRow("disc-1", undefined, url).toJSON();
    expect(live.components.some((c) => "url" in c && c.url === url)).toBe(true);
  });
});
