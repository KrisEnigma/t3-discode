import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AttachmentBuilder, MessageFlags } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge, extractTraceItems } from "../src/discord/bridge.js";
import {
  buildHtmlArtifactCaption,
  buildHtmlArtifactFallbackMessage,
  extractHtmlRenderSpec,
  findChromeBinary,
  isHtmlPreviewToolName,
  isHtmlRenderToolName,
  isInteractiveHtmlArtifact,
  looksLikeTruncatedHtmlRenderTrace,
  prepareHtmlForRender,
  renderHtmlToPng,
  resolveHtmlArtifactContent,
  slugifyArtifactFilename,
} from "../src/discord/html-renderer.js";
import type { T3ThreadReadResult } from "../src/mcp/client.js";
import type { ThreadBinding } from "../src/state/store.js";

function makeBridge(mockT3: Record<string, unknown>, extraConfig: Record<string, unknown> = {}) {
  const mockLogger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  return new DiscordT3Bridge(
    {
      discordToken: "tok",
      discordClientId: "123456789012345678",
      discordGuildId: "123456789012345679",
      allowedUserIds: new Set(["123456789012345680"]),
      activePollIntervalMs: 2500,
      eventFallbackPollMs: 10000,
      ...extraConfig,
    } as never,
    mockT3 as never,
    {} as never,
    mockLogger as never,
  );
}

describe("HTML artifact renderer and remote fallback", () => {
  it("recognizes html_render / html_preview tool names and truncated html_render traces", () => {
    expect(isHtmlRenderToolName("t3-code.html_render")).toBe(true);
    expect(isHtmlRenderToolName("mcp__t3-code__html_render")).toBe(true);
    expect(isHtmlRenderToolName("html_render")).toBe(true);
    expect(isHtmlRenderToolName("t3-code.html_preview")).toBe(false);
    expect(isHtmlPreviewToolName("t3-code.html_preview")).toBe(true);

    expect(
      looksLikeTruncatedHtmlRenderTrace({
        type: "dynamic_tool",
        textTruncated: true,
        text: '{"toolName":"t3-code.html_render","input":{"height":563,"html":"<div>...',
      }),
    ).toBe(true);

    expect(
      looksLikeTruncatedHtmlRenderTrace({
        type: "dynamic_tool",
        textTruncated: false,
        text: '{"toolName":"t3-code.html_render","input":{}}',
      }),
    ).toBe(false);
  });

  it("extracts HtmlRenderSpec with desktop height preference and repairs truncated head CSS", () => {
    const raw = JSON.stringify({
      toolName: "t3-code.html_render",
      input: {
        title: "PixelGame release downloads",
        height: 563,
        html: "[Earlier output truncated]\n\n: 2px; }\n  .section { display: flex; }\n</style>\n</head>\n<body><div class=\"wrap\">Chart</div></body></html>",
      },
      output: JSON.stringify({
        htmlRender: {
          attachmentId: "att-123-html",
          title: "PixelGame release downloads",
          height: 563,
          heights: [
            [320, 704],
            [728, 580],
          ],
        },
      }),
    });

    const spec = extractHtmlRenderSpec(raw);
    expect(spec).toEqual({
      title: "PixelGame release downloads",
      height: 580,
      width: 760,
      html: expect.stringContaining("<div class=\"wrap\">Chart</div>"),
      filePath: undefined,
      attachmentId: "att-123-html",
    });

    const prepared = prepareHtmlForRender(spec!.html!);
    expect(prepared).not.toContain("[Earlier output truncated]");
    expect(prepared).toContain("data-t3-discord-base");
    expect(prepared).toContain("--chart-1:");
    expect(prepared).toContain("<style>\n\n  .section { display: flex; }");
    expect(prepared).toContain("<body><div class=\"wrap\">Chart</div></body>");

    // Saved T3 Code HTML attachments with `@media (prefers-color-scheme: light)` strip light mode
    const savedT3Html =
      '<!doctype html><html><head><style id="t3-theme">:root{color-scheme:dark;--background:#0a0a0a;}@media (prefers-color-scheme: light){:root{color-scheme:light;--background:#fcfcfc;}}</style></head><body><button>Filter</button></body></html>';
    const preparedSaved = prepareHtmlForRender(savedT3Html);
    expect(preparedSaved).toContain("--background:#0a0a0a");
    expect(preparedSaved).not.toContain("prefers-color-scheme: light");
    expect(preparedSaved).not.toContain("data-t3-discord-base");
    expect(isInteractiveHtmlArtifact(savedT3Html)).toBe(true);
    expect(isInteractiveHtmlArtifact("<div>Static chart only</div>")).toBe(false);
  });

  it("resolves local attachment and filePath before inline HTML, and builds clean fallback links", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "t3-html-att-"));
    try {
      await fs.mkdir(path.join(tmpDir, "attachments"), { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, "attachments", "att-local-1.html"),
        "<!doctype html><html><body>Local attachment HTML</body></html>",
      );

      const resolvedLocal = await resolveHtmlArtifactContent(
        {
          title: "Local chart",
          height: 400,
          attachmentId: "att-local-1",
          html: "inline fallback",
        },
        { isLocal: true, t3UserdataDir: tmpDir },
      );
      expect(resolvedLocal).toContain("Local attachment HTML");

      // Remote thread skips local disk and uses inline HTML
      const resolvedRemoteInline = await resolveHtmlArtifactContent(
        {
          title: "Remote chart",
          height: 400,
          attachmentId: "att-local-1",
          html: "<div>Remote inline</div>",
        },
        { isLocal: false, t3UserdataDir: tmpDir },
      );
      expect(resolvedRemoteInline).toBe("<div>Remote inline</div>");

      // Remote path-only artifact returns undefined so fallback link triggers
      const resolvedRemotePathOnly = await resolveHtmlArtifactContent(
        {
          title: "Remote file chart",
          height: 400,
          filePath: "C:\\Users\\alex\\chart.html",
        },
        { isLocal: false, t3UserdataDir: tmpDir },
      );
      expect(resolvedRemotePathOnly).toBeUndefined();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }

    expect(slugifyArtifactFilename("PixelGame release downloads!")).toBe(
      "pixelgame-release-downloads.png",
    );

    expect(
      buildHtmlArtifactCaption({
        title: "Downloads",
        t3WebUrl: "https://t3.example.com/",
        t3ThreadId: "mcp:launch:abc",
        environmentId: "env-laptop",
      }),
    ).toBe("📊 **Downloads** · [Open in T3 Code](<https://t3.example.com/threads/env-laptop/mcp%3Alaunch%3Aabc>)");

    expect(
      buildHtmlArtifactFallbackMessage({
        title: "Downloads",
        environmentLabel: "laptop",
        t3ThreadId: "mcp:launch:abc",
        environmentId: "env-laptop",
      }),
    ).toContain("t3-thread://v2/env-laptop/mcp:launch:abc");
  });

  it("hydrates and renders inline html_render to a real PNG attachment and falls back cleanly for remote path-only artifacts", async () => {
    const chrome = await findChromeBinary();
    const sampleHtml =
      "<!doctype html><html><head><style>.card{padding:16px;background:var(--card);border:1px solid var(--border);border-radius:var(--radius);}</style></head><body><div class=\"card\"><h2>Test Chart</h2><p>Rendered cleanly</p></div></body></html>";

    if (chrome) {
      const png = await renderHtmlToPng(sampleHtml, { width: 600, height: 240 });
      // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
      expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
      expect(png.length).toBeGreaterThan(500);
      // Short content is trimmed below the requested viewport height (240 + 40 headroom) * 2x
      const pngHeight = png.readUInt32BE(20);
      expect(pngHeight).toBeGreaterThan(60);
      expect(pngHeight).toBeLessThan(560);
    }

    const fullInlineJson = JSON.stringify({
      toolName: "t3-code.html_render",
      input: { title: "Release Downloads", height: 240, html: sampleHtml },
      output: JSON.stringify({
        htmlRender: { attachmentId: "att-remote-1", title: "Release Downloads", height: 240 },
      }),
    });
    const remotePathOnlyJson = JSON.stringify({
      toolName: "t3-code.html_render",
      input: { title: "Local-Path-Only Chart", height: 300, path: "C:\\Users\\alex\\chart.html" },
      output: JSON.stringify({
        htmlRender: { attachmentId: "att-remote-2", title: "Local-Path-Only Chart", height: 300 },
      }),
    });

    const readFullItemText = vi.fn(async () => fullInlineJson);
    const bridge = makeBridge(
      { readFullItemText },
      { t3WebUrl: "https://t3.example.com" },
    );

    const sentPayloads: Array<{ content?: string; files?: AttachmentBuilder[]; flags?: number }> = [];
    const mockThreadChannel = {
      send: vi.fn(async (payload: { content?: string; files?: AttachmentBuilder[]; flags?: number }) => {
        sentPayloads.push(payload);
        return { id: `msg-${sentPayloads.length}`, content: payload.content ?? "", edit: vi.fn() };
      }),
    };

    const binding: ThreadBinding = {
      discordThreadId: "d-laptop-1",
      discordChannelId: "c-1",
      t3ThreadId: "mcp:launch:pc1",
      environmentId: "env-laptop",
      environmentLabel: "laptop",
      lastReadPosition: 0,
      createdByUserId: "u-1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const tracker = {
      discordThreadId: "d-laptop-1",
      t3ThreadId: "mcp:launch:pc1",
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
          position: 1,
          itemId: "hr-inline",
          type: "dynamic_tool",
          status: "completed",
          title: null,
          text: fullInlineJson.slice(0, 90),
          textTruncated: true,
          nextTextOffset: 90,
        },
        {
          position: 2,
          itemId: "hr-path-only",
          type: "dynamic_tool",
          status: "completed",
          title: null,
          text: remotePathOnlyJson,
          textTruncated: false,
        },
      ],
    };

    // Quick sanity check on extractTraceItems
    const extracted = extractTraceItems({ items: [readRes.items![1]!] }, 0);
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.renderStyle).toBe("plain");
    expect(extracted[0]?.htmlRenderSpec?.title).toBe("Local-Path-Only Chart");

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
    expect(sentPayloads).toHaveLength(2);

    // 1. Inline html_render posted full-width (no V2 flag) with rendered PNG (when Chrome is present)
    expect(sentPayloads[0]?.flags).toBe(MessageFlags.SuppressNotifications);
    expect(sentPayloads[0]?.content).toContain("📊 **Release Downloads**");
    expect(sentPayloads[0]?.content).toContain("https://t3.example.com/threads/env-laptop/mcp%3Alaunch%3Apc1");
    if (chrome) {
      expect(sentPayloads[0]?.files).toHaveLength(1);
      expect(sentPayloads[0]?.files?.[0]?.name).toBe("release-downloads.png");
    }

    // 2. Remote path-only artifact gracefully falls back to clickable T3 link with reason
    expect(sentPayloads[1]?.flags).toBe(MessageFlags.SuppressNotifications);
    expect(sentPayloads[1]?.files).toBeUndefined();
    expect(sentPayloads[1]?.content).toContain("📊 **Local-Path-Only Chart**");
    expect(sentPayloads[1]?.content).toContain("Open in T3 Code");
    expect(sentPayloads[1]?.content).toContain("remote HTML file not inline in trace");
  }, 60_000);
});

describe("renderHtmlToPng retry", () => {
  it("retries once with a fresh profile when Chrome hangs or writes no screenshot", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fake-chrome-"));
    const chromePath = path.join(dir, "chrome");
    const log = path.join(dir, "calls.log");
    await fs.writeFile(chromePath, `#!/bin/sh\necho "$1" >> "${log}"\n`, { mode: 0o755 });
    try {
      await expect(renderHtmlToPng("<p>hi</p>", { chromePath })).rejects.toThrow(/ENOENT/);
      const profiles = (await fs.readFile(log, "utf8")).trim().split("\n");
      expect(profiles).toHaveLength(2);
      expect(new Set(profiles).size).toBe(2);

      // Hangs the first time, works the second time.
      const hangOnce = `#!/bin/sh
if [ ! -e "${dir}/hung" ]; then touch "${dir}/hung"; exec sleep 30; fi
for a in "$@"; do case "$a" in --screenshot=*) printf png > "\${a#--screenshot=}";; esac; done
`;
      await fs.writeFile(chromePath, hangOnce, { mode: 0o755 });
      const png = await renderHtmlToPng("<p>hi</p>", { chromePath, timeoutMs: 1000 });
      expect(png.toString()).toBe("png");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
