import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AttachmentBuilder, MessageFlags } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  computeSafeActivityCursor,
  DiscordT3Bridge,
  extractLocalImagePaths,
  extractTraceItems,
  formatCompactToolLine,
  formatToolTraceDetail,
  looksLikeTruncatedImageTrace,
} from "../src/discord/bridge.js";
import {
  chunkMutedThinkingTrace,
  formatTodoListTrace,
  parseTodoListSteps,
} from "../src/discord/v2-layout.js";
import type { T3ThreadReadResult } from "../src/mcp/client.js";
import type { ThreadBinding } from "../src/state/store.js";

// Minimal valid 1x1 JPEG/PNG base64 payloads for testing
const SAMPLE_JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString("base64");
const SAMPLE_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function makeBridge(mockT3: Record<string, unknown>) {
  const mockLogger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const bridge = new DiscordT3Bridge(
    {
      discordToken: "tok",
      discordClientId: "123456789012345678",
      discordGuildId: "123456789012345679",
      allowedUserIds: new Set(["123456789012345680"]),
      activePollIntervalMs: 2500,
      eventFallbackPollMs: 10000,
    } as never,
    mockT3 as never,
    {} as never,
    mockLogger as never,
  );
  return bridge;
}

function extractV2ContainerText(payload?: {
  content?: string;
  components?: Array<{ toJSON?: () => unknown }>;
}): string {
  if (payload?.content) return payload.content;
  const first = payload?.components?.[0]?.toJSON?.() as
    | { components?: Array<{ content?: string }> }
    | undefined;
  return (first?.components ?? [])
    .map((c) => (typeof c.content === "string" ? c.content : ""))
    .filter(Boolean)
    .join("\n");
}

describe("tool trace image extraction and sanitization", () => {
  it("extracts inline base64 images and replaces them with clean placeholders", () => {
    const raw = JSON.stringify({
      toolName: "read",
      input: { path: "C:\\Users\\alex\\photo_0001.jpg" },
      output: {
        content: [
          { type: "text", text: "Image read successfully" },
          { type: "image", mimeType: "image/jpeg", data: SAMPLE_JPEG_B64 },
        ],
      },
    });

    const { detail, images } = formatToolTraceDetail(raw, "Read C:\\Users\\alex\\photo_0001.jpg");
    expect(images).toEqual([{ mimeType: "image/jpeg", data: SAMPLE_JPEG_B64 }]);
    expect(detail).toContain('"[image: image/jpeg]"');
    expect(detail).not.toContain(SAMPLE_JPEG_B64);
  });

  it("redacts unterminated base64 strings when JSON is truncated mid-data", () => {
    const longB64 = "/9j/4AAQSkZJRgABAQAAAQABAAD/" + "A".repeat(400);
    const truncated = `{"toolName":"read","input":{"path":"C:\\\\Users\\\\alex\\\\photo_0001.jpg"},"output":{"content":[{"type":"text","text":"Image read successfully"},{"type":"image","mimeType":"image/jpeg","data":"${longB64}`;

    const { detail, images } = formatToolTraceDetail(truncated, "Read photo_0001.jpg");
    expect(images).toEqual([]);
    expect(detail).toContain('"data":"[omitted base64]"');
    expect(detail).not.toContain("/9j/4AAQSkZJRg");
  });

  it("detects truncated image-bearing traces while ignoring non-image truncated traces", () => {
    expect(
      looksLikeTruncatedImageTrace({
        type: "dynamic_tool",
        textTruncated: true,
        text: '{"toolName":"read","output":{"content":[{"type":"image","mimeType":"image/jpeg","data":"/9j/4AAQ',
      }),
    ).toBe(true);

    expect(
      looksLikeTruncatedImageTrace({
        type: "dynamic_tool",
        textTruncated: true,
        text: '{"toolName":"orchestrator_capabilities","output":"{\\"providers\\":[...]',
      }),
    ).toBe(false);

    expect(
      looksLikeTruncatedImageTrace({
        type: "dynamic_tool",
        textTruncated: false,
        text: '{"toolName":"read","output":{"content":[{"type":"image","mimeType":"image/jpeg","data":"/9j/4AAQ"}]}}',
      }),
    ).toBe(false);
  });

  it("extracts local image paths from JSON, truncated JSON, and title fallback", () => {
    expect(
      extractLocalImagePaths(
        JSON.stringify({
          toolName: "Read",
          input: { Path: "/tmp/test-trace.png", path: "/tmp/test-trace.png" },
          output: "Showing binary file of type image/png",
        }),
      ),
    ).toEqual(["/tmp/test-trace.png"]);

    expect(
      extractLocalImagePaths('{"toolName":"read","input":{"path":"/tmp/cut-off.webp"},"output":"...'),
    ).toEqual(["/tmp/cut-off.webp"]);

    expect(extractLocalImagePaths("", "Read /tmp/from-title.jpg")).toEqual(["/tmp/from-title.jpg"]);
  });

  it("hydrates truncated inline base64 tool traces and attaches decoded image without leaking base64", async () => {
    const bigB64 = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(2400, 0x42),
    ]).toString("base64");
    const fullJson = JSON.stringify({
      toolName: "read",
      input: { path: "C:\\Users\\alex\\photo_0001.jpg" },
      output: {
        content: [
          { type: "text", text: "Image read successfully" },
          { type: "image", mimeType: "image/jpeg", data: bigB64 },
        ],
      },
    });
    const truncatedPrefix = fullJson.slice(0, 2500);

    const readFullItemText = vi.fn(async () => fullJson);
    const bridge = makeBridge({ readFullItemText });

    const sentPayloads: Array<{ content?: string; files?: AttachmentBuilder[] }> = [];
    const mockThreadChannel = {
      send: vi.fn(async (payload: { content?: string; files?: AttachmentBuilder[] }) => {
        sentPayloads.push(payload);
        return {
          id: `msg-${sentPayloads.length}`,
          content: payload.content ?? "",
          edit: vi.fn(async () => undefined),
        };
      }),
    };

    const binding: ThreadBinding = {
      discordThreadId: "d-1",
      discordChannelId: "c-1",
      t3ThreadId: "t-remote",
      environmentId: "env-laptop",
      lastReadPosition: 100,
      createdByUserId: "u-1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const tracker = {
      discordThreadId: "d-1",
      t3ThreadId: "t-remote",
      startedAt: Date.now(),
      thinkingMessages: new Map(),
      thinkingTextCache: new Map(),
      hydratedItemTexts: new Map(),
      attachedImageKeys: new Set<string>(),
      completedTraceKeys: new Set<string>(),
    };

    const readRes: T3ThreadReadResult = {
      items: [
        {
          position: 101,
          itemId: "item-img-1",
          type: "dynamic_tool",
          status: "completed",
          title: "Read C:\\Users\\alex\\photo_0001.jpg",
          text: truncatedPrefix,
          textTruncated: true,
          nextTextOffset: 2500,
        },
      ],
    };

    const syncFn = (
      bridge as unknown as {
        syncThinkingHistory: (
          b: ThreadBinding,
          ch: typeof mockThreadChannel,
          tr: typeof tracker,
          res: T3ThreadReadResult,
        ) => Promise<boolean>;
      }
    ).syncThinkingHistory.bind(bridge);

    await syncFn(binding, mockThreadChannel, tracker, readRes);

    expect(readFullItemText).toHaveBeenCalledTimes(1);
    expect(readFullItemText).toHaveBeenCalledWith(
      "t-remote",
      expect.objectContaining({ itemId: "item-img-1" }),
      "env-laptop",
      { view: "activity", maxChunks: 200 },
    );
    expect(sentPayloads).toHaveLength(1);
    const renderedText = extractV2ContainerText(sentPayloads[0] as never);
    expect(renderedText).toBe("📖 `Read alex/photo_0001.jpg`");
    expect(renderedText).not.toContain("/9j/");
    expect(renderedText).not.toContain('"toolName"');
    expect(sentPayloads[0]?.files).toHaveLength(1);
    expect(sentPayloads[0]?.files?.[0]).toBeInstanceOf(AttachmentBuilder);
    expect(sentPayloads[0]?.files?.[0]?.name).toBe("trace-1.jpg");
    expect(Buffer.isBuffer(sentPayloads[0]?.files?.[0]?.attachment)).toBe(true);
    expect((sentPayloads[0]?.files?.[0]?.attachment as Buffer).equals(Buffer.from(bigB64, "base64"))).toBe(true);

    // Subsequent poll tick for the same completed item must NOT re-hydrate or re-send
    await syncFn(binding, mockThreadChannel, tracker, readRes);
    expect(readFullItemText).toHaveBeenCalledTimes(1);
    expect(sentPayloads).toHaveLength(1);
  });

  it("attaches local image files for local read_file traces and attaches on edit when streaming completes", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "t3-trace-img-"));
    const imgPath = path.join(tmpDir, "test-trace.png");
    await fs.writeFile(imgPath, SAMPLE_PNG_BYTES);

    try {
      const bridge = makeBridge({ readFullItemText: vi.fn() });

      const sentPayloads: Array<{ content?: string; files?: AttachmentBuilder[]; flags?: number }> = [];
      const editCalls: Array<{ content?: string; files?: AttachmentBuilder[] }> = [];
      const mockThreadChannel = {
        send: vi.fn(async (payload: { content?: string; files?: AttachmentBuilder[]; flags?: number }) => {
          sentPayloads.push(payload);
          const msg = {
            id: `msg-${sentPayloads.length}`,
            content: payload.content ?? "",
            edit: vi.fn(async (editPayload: { content?: string; files?: AttachmentBuilder[] }) => {
              editCalls.push(editPayload);
              if (editPayload.content !== undefined) msg.content = editPayload.content;
            }),
          };
          return msg;
        }),
      };

      const binding: ThreadBinding = {
        discordThreadId: "d-local",
        discordChannelId: "c-1",
        t3ThreadId: "t-local",
        lastReadPosition: 10,
        createdByUserId: "u-1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const tracker = {
        discordThreadId: "d-local",
        t3ThreadId: "t-local",
        startedAt: Date.now(),
        thinkingMessages: new Map(),
        thinkingTextCache: new Map(),
        hydratedItemTexts: new Map(),
        attachedImageKeys: new Set<string>(),
        completedTraceKeys: new Set<string>(),
      };

      const syncFn = (
        bridge as unknown as {
          syncThinkingHistory: (
            b: ThreadBinding,
            ch: typeof mockThreadChannel,
            tr: typeof tracker,
            res: T3ThreadReadResult,
          ) => Promise<boolean>;
        }
      ).syncThinkingHistory.bind(bridge);

      // 1. Direct completed local read_file trace
      await syncFn(binding, mockThreadChannel, tracker, {
        items: [
          {
            position: 11,
            itemId: "item-local-1",
            type: "dynamic_tool",
            status: "completed",
            title: `Read ${imgPath}`,
            text: JSON.stringify({
              toolName: "Read",
              input: { Path: imgPath, path: imgPath },
              output: "Showing binary file of type image/png",
            }),
          },
        ],
      });

      expect(sentPayloads).toHaveLength(1);
      expect(sentPayloads[0]?.flags).toBe(
        MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications,
      );
      expect(sentPayloads[0]?.files).toHaveLength(1);
      expect(sentPayloads[0]?.files?.[0]?.name).toBe("test-trace.png");
      expect(sentPayloads[0]?.files?.[0]?.attachment).toBe(imgPath);

      // 2. Streaming trace: first poll has status running without image, second poll completes with inline image
      await syncFn(binding, mockThreadChannel, tracker, {
        items: [
          {
            position: 12,
            itemId: "item-stream-1",
            type: "dynamic_tool",
            status: "running",
            title: "Read remote.jpg",
            text: JSON.stringify({ toolName: "read", input: { path: "C:\\remote.jpg" } }),
          },
        ],
      });
      expect(sentPayloads).toHaveLength(2);
      expect(sentPayloads[1]?.flags).toBe(
        MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications,
      );
      expect(sentPayloads[1]?.files).toBeUndefined();

      await syncFn(binding, mockThreadChannel, tracker, {
        items: [
          {
            position: 12,
            itemId: "item-stream-1",
            type: "dynamic_tool",
            status: "completed",
            title: "Read remote.jpg",
            text: JSON.stringify({
              toolName: "read",
              input: { path: "C:\\remote.jpg" },
              output: {
                content: [{ type: "image", mimeType: "image/jpeg", data: SAMPLE_JPEG_B64 }],
              },
            }),
          },
        ],
      });
      expect(editCalls).toHaveLength(1);
      const editedText = extractV2ContainerText(editCalls[0] as never);
      expect(editedText).toBe("📖 `Read remote.jpg`");
      expect(editedText).not.toContain('"toolName"');
      expect(editCalls[0]?.files).toHaveLength(1);
      expect(editCalls[0]?.files?.[0]?.name).toBe("trace-1.jpg");

      // Sanity check extractTraceItems includes image signature in cacheKey
      const traces = extractTraceItems(
        {
          items: [
            {
              position: 13,
              itemId: "item-check",
              type: "dynamic_tool",
              status: "completed",
              title: "Read img",
              text: JSON.stringify({
                toolName: "read",
                output: { content: [{ type: "image", mimeType: "image/jpeg", data: SAMPLE_JPEG_B64 }] },
              }),
            },
          ],
        },
        0,
      );
      expect(traces[0]?.cacheKey).toContain("img:1");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("groups consecutive non-media tool calls into compact 1-liners and breaks on media or thinking", () => {
    const traces = extractTraceItems(
      {
        items: [
          {
            position: 1,
            itemId: "t1",
            type: "dynamic_tool",
            status: "completed",
            title: "Read /home/user/src/t3-discode/tests/tool-trace-images.test.ts",
            text: JSON.stringify({
              toolName: "Read",
              input: {
                Path: "/home/user/src/t3-discode/tests/tool-trace-images.test.ts",
                StartLine: 210,
                EndLine: 260,
              },
              output: "Showing lines 210-260 of 366\n...",
            }),
          },
          {
            position: 2,
            itemId: "t2",
            type: "command_execution",
            status: "completed",
            title: "npm test",
            text: JSON.stringify({ command: "npm test", output: "39 passed" }),
          },
          {
            position: 3,
            itemId: "t3",
            type: "dynamic_tool",
            status: "completed",
            title:
              "Read C:\\Users\\alex\\.t3\\scratch\\2026-12-16-example-thread-00000000\\frame_check.jpg",
            text: JSON.stringify({
              toolName: "read",
              input: {
                path: "C:\\Users\\alex\\.t3\\scratch\\2026-12-16-example-thread-00000000\\frame_check.jpg",
              },
              output: { content: [{ type: "image", mimeType: "image/jpeg", data: SAMPLE_JPEG_B64 }] },
            }),
          },
          {
            position: 4,
            itemId: "t4",
            type: "reasoning",
            status: "completed",
            text: "Looks good, let me edit the file now.",
          },
          {
            position: 5,
            itemId: "t5",
            type: "file_change",
            status: "completed",
            title: "Changed files",
            text: "/home/user/src/t3-discode/src/discord/bridge.ts",
          },
          {
            position: 6,
            itemId: "t6",
            type: "command_execution",
            status: "failed",
            title: "npm run check",
            text: JSON.stringify({ error: "TS2304: Cannot find name foo" }),
          },
          {
            position: 7,
            itemId: "t7",
            type: "command_execution",
            status: "completed",
            title: undefined,
            text: '$ cd ~/projects/example/panel && grep -n "^export" ops.mjs | head -20\n10:export const STATUS_OPEN = []',
          },
        ],
      },
      0,
    );

    expect(traces).toHaveLength(4);
    // 1. First burst (t1 + t2) grouped and finalized because media item t3 follows
    expect(traces[0]?.key).toBe("tool-group:t1");
    expect(traces[0]?.completed).toBe(true);
    expect(traces[0]?.chunks).toEqual([
      "📖 `Read tests/tool-trace-images.test.ts` *(L210–260)*\n💻 `npm test`",
    ]);

    // 2. Media tool t3 stays standalone with compact filename and extracted image
    expect(traces[1]?.key).toBe("t3");
    expect(traces[1]?.chunks).toEqual(["📖 `Read frame_check.jpg`"]);
    expect(traces[1]?.images).toHaveLength(1);

    // 3. Thinking trace stays full and standalone
    expect(traces[2]?.key).toBe("t4");
    expect(traces[2]?.chunks[0]).toContain("Looks good, let me edit the file now.");

    // 4. Trailing burst (file_change t5 + failed t6 + plain-text "$ ..." command t7) stays open
    expect(traces[3]?.key).toBe("tool-group:t5");
    expect(traces[3]?.completed).toBe(false);
    expect(traces[3]?.chunks).toEqual([
      '📝 `discord/bridge.ts`\n💻 `npm run check` ❌\n💻 `cd ~/projects/example/panel && grep -n "^export" ops.mjs | head -20`',
    ]);
  });

  it("renders notification dividers and keeps consecutive same-run assistant blocks together", () => {
    const traces = extractTraceItems(
      {
        items: [
          {
            position: 110,
            itemId: "a1",
            runId: "run:1",
            type: "assistant_message",
            status: "completed",
            text: "First paragraph of run 1.",
          },
          {
            position: 111,
            itemId: "a2",
            runId: "run:1",
            type: "assistant_message",
            status: "completed",
            text: "Second paragraph of run 1.",
          },
          {
            position: 113,
            itemId: "n1",
            runId: "run:2",
            type: "notification",
            status: "completed",
            text: "Background activity updated",
          },
          {
            position: 114,
            itemId: "a3",
            runId: "run:2",
            type: "assistant_message",
            status: "completed",
            text: "Follow-up after background activity.",
          },
        ],
      },
      100,
    );

    // Run 1 assistant messages are emitted before the run-2 notification divider,
    // followed by the notification itself; final trailing run-2 reply is left for deliverAssistantMessages.
    expect(traces.map((t) => t.chunks[0])).toEqual([
      "First paragraph of run 1.",
      "Second paragraph of run 1.",
      "-# ⚡ Background activity updated",
    ]);

    // Without a subsequent notification/tool, consecutive same-run assistant blocks are NOT split inline
    const singleRunTraces = extractTraceItems(
      {
        items: [
          {
            position: 110,
            itemId: "a1",
            runId: "run:1",
            type: "assistant_message",
            status: "completed",
            text: "Part 1",
          },
          {
            position: 111,
            itemId: "a2",
            runId: "run:1",
            type: "assistant_message",
            status: "completed",
            text: "Part 2",
          },
        ],
      },
      100,
    );
    expect(singleRunTraces).toHaveLength(0);
  });

  it("renders search, Tasks, subagents, Windows paths, and collapsed edits in V2 trace boxes", () => {
    const searchTraces = extractTraceItems(
      {
        items: [
          {
            position: 1,
            itemId: "s1",
            type: "file_search",
            status: "completed",
            title: "Searched Discord Components V2",
            text: JSON.stringify({ pattern: "Discord Components V2" }),
          },
          {
            position: 2,
            itemId: "s2",
            type: "web_search",
            status: "completed",
            title: undefined,
            text: JSON.stringify({ query: "discord.js ContainerBuilder" }),
          },
        ],
      },
      0,
    );
    expect(searchTraces).toHaveLength(1);
    expect(searchTraces[0]?.renderStyle).toBe("container");
    expect(searchTraces[0]?.chunks).toEqual([
      "🔍 `Searched Discord Components V2`\n🔍 `Searched discord.js ContainerBuilder`",
    ]);

    // Failed file_change strips error prose & unified diffs, and shortens Windows /f:/ and /C:/ paths
    const failedEditLine = formatCompactToolLine({
      kind: "file_change",
      title: "Changed files",
      text:
        "/home/user/src/t3-discode/tests/tool-trace-images.test.ts\n" +
        "no edits were applied; fix these and send all the edits again:\n" +
        "- edit 1: target content not found in the file; the Target must exactly match existing file text",
      failed: true,
    });
    expect(failedEditLine).toBe("📝 `tests/tool-trace-images.test.ts` ❌");

    const winDiffEditLine = formatCompactToolLine({
      kind: "file_change",
      title: "Changed files",
      text:
        "/f:/Projects/pixel-game/tests/test_classic_source.py\n" +
        "--- /f:/Projects/pixel-game/tests/test_classic_source.py\n" +
        "+++ /f:/Projects/pixel-game/tests/test_classic_source.py\n" +
        "@@ -45,7 +45,7 @@\n",
    });
    expect(winDiffEditLine).toBe("📝 `tests/test_classic_source.py`");

    const winScratchEditLine = formatCompactToolLine({
      kind: "file_change",
      title: "Changed files",
      text: "/C:/Users/alex/.t3/userdata/providers/antigravity/abc/brain/def/scratch/record_showcase.py",
    });
    expect(winScratchEditLine).toBe("📝 `scratch/record_showcase.py`");

    const muted = chunkMutedThinkingTrace("Checking layout.\n\n```ts\nconst x = 1;\n```");
    expect(muted[0]).toContain("-# 💭 **Thought**");
    expect(muted[0]).toContain("-# Checking layout.");
    expect(muted[0]).toContain("const x = 1;");

    // Tasks checklist parsing & formatting
    const rawTodo = [
      "[completed] Inspect screenshots and todo_list payload",
      "[running] Redesign full-width Discord layout",
      "[pending] Add tests and restart bot",
    ].join("\n");
    expect(parseTodoListSteps(rawTodo)).toEqual([
      { status: "completed", title: "Inspect screenshots and todo_list payload" },
      { status: "running", title: "Redesign full-width Discord layout" },
      { status: "pending", title: "Add tests and restart bot" },
    ]);
    const formattedTodo = formatTodoListTrace(rawTodo);
    expect(formattedTodo).toBe(
      [
        "📋 **Tasks 1/3** · *Redesign full-width Discord layout*",
        "-# ✓ Inspect screenshots and todo_list payload",
        "-# ◉ **Redesign full-width Discord layout**",
        "-# ○ Add tests and restart bot",
      ].join("\n"),
    );

    const allDoneTodo = formatTodoListTrace(
      "[completed] Step A\n[completed] Step B",
    );
    expect(allDoneTodo).toBe("✅ **Tasks 2/2**\n-# ✓ Step A\n-# ✓ Step B");

    // Multiple todo_list updates in the same run coalesce under one stable key
    const todoTraces = extractTraceItems(
      {
        items: [
          {
            position: 10,
            itemId: "todo-1",
            runId: "run:17",
            type: "todo_list",
            status: "running",
            text: "[running] Step A\n[pending] Step B",
          },
          {
            position: 11,
            itemId: "todo-2",
            runId: "run:17",
            type: "todo_list",
            status: "completed",
            text: "[completed] Step A\n[completed] Step B",
          },
        ],
      },
      0,
    );
    expect(todoTraces).toHaveLength(1);
    expect(todoTraces[0]?.key).toBe("todo-list:run:17");
    expect(todoTraces[0]?.renderStyle).toBe("container");
    expect(todoTraces[0]?.completed).toBe(false);
    expect(todoTraces[0]?.chunks[0]).toContain("✅ **Tasks 2/2**");

    // Subagent items group together, update running -> done, and duplicate edits + remote PNG reads stay grouped
    const remoteTraces = extractTraceItems(
      {
        items: [
          {
            position: 74,
            itemId: "sub-1",
            type: "subagent",
            status: "running",
            title: "Web & Wiki Researcher",
            text: "Research web presence",
          },
          {
            position: 75,
            itemId: "sub-2",
            type: "subagent",
            status: "idle",
            title: "Packaging & PK7 Researcher",
            text: "Research packaging",
          },
          {
            position: 76,
            itemId: "edit-1",
            type: "file_change",
            status: "completed",
            title: "Changed files",
            text: "/f:/Projects/pixel-game/src/pixel_game/ui.py",
          },
          {
            position: 77,
            itemId: "edit-2",
            type: "file_change",
            status: "completed",
            title: "Changed files",
            text: "/f:/Projects/pixel-game/src/pixel_game/ui.py",
          },
          {
            position: 78,
            itemId: "read-img-1",
            type: "dynamic_tool",
            status: "completed",
            title: "Read /C:/Users/alex/.t3/brain/abc/scratch/vframe_2.png",
            text: JSON.stringify({ toolName: "Read", input: { Path: "C:\\vframe_2.png" } }),
          },
          {
            position: 79,
            itemId: "read-img-2",
            type: "dynamic_tool",
            status: "completed",
            title: "Read /C:/Users/alex/.t3/brain/abc/scratch/vframe_17.png",
            text: JSON.stringify({ toolName: "Read", input: { Path: "C:\\vframe_17.png" } }),
          },
        ],
      },
      0,
      undefined,
      { allowLocalImages: false },
    );
    expect(remoteTraces).toHaveLength(2);
    expect(remoteTraces[0]?.key).toBe("subagent-group:sub-1");
    expect(remoteTraces[0]?.renderStyle).toBe("container");
    expect(remoteTraces[0]?.completed).toBe(false);
    expect(remoteTraces[0]?.chunks).toEqual([
      "🤖 **Web & Wiki Researcher** · *running…*\n✅ **Packaging & PK7 Researcher** · *done*",
    ]);
    expect(remoteTraces[1]?.key).toBe("tool-group:edit-1");
    expect(remoteTraces[1]?.chunks).toEqual([
      "📝 `pixel_game/ui.py` ×2\n📖 `Read scratch/vframe_2.png`\n📖 `Read scratch/vframe_17.png`",
    ]);

    // computeSafeActivityCursor holds before open todo_list or running subagent, and advances once idle/completed
    const openCursor = computeSafeActivityCursor(
      {
        items: [
          { position: 5, type: "reasoning", status: "completed", text: "Plan" },
          {
            position: 6,
            type: "todo_list",
            status: "running",
            text: "[running] Step A\n[pending] Step B",
          },
          { position: 7, type: "reasoning", status: "completed", text: "Next" },
        ],
      },
      0,
      { deliveredAssistantKeys: new Set(), deliveredAssistantPositions: new Set() },
    );
    expect(openCursor).toBe(5);

    const runningSubCursor = computeSafeActivityCursor(
      {
        items: [
          { position: 5, type: "reasoning", status: "completed", text: "Plan" },
          { position: 6, type: "subagent", status: "running", title: "Researcher", text: "..." },
          { position: 7, type: "reasoning", status: "completed", text: "Next" },
        ],
      },
      0,
      { deliveredAssistantKeys: new Set(), deliveredAssistantPositions: new Set() },
    );
    expect(runningSubCursor).toBe(5);

    const doneCursor = computeSafeActivityCursor(
      {
        items: [
          { position: 5, type: "reasoning", status: "completed", text: "Plan" },
          {
            position: 6,
            type: "todo_list",
            status: "completed",
            text: "[completed] Step A\n[completed] Step B",
          },
          { position: 7, type: "subagent", status: "idle", title: "Researcher", text: "..." },
          { position: 8, type: "reasoning", status: "completed", text: "Next" },
        ],
      },
      0,
      { deliveredAssistantKeys: new Set(), deliveredAssistantPositions: new Set() },
    );
    expect(doneCursor).toBe(8);
  });
});
