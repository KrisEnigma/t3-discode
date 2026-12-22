import { describe, expect, it } from "vitest";
import {
  buildDiscordThreadName,
  chunkMarkdownForDiscord,
  chunkThinkingTrace,
  chunkToolTrace,
  expandDiscordThreadMentions,
  formatLinksForDiscord,
  setT3ThreadResolver,
  formatStatusBadge,
  splitMarkdownByDividers,
  truncateForThreadName,
} from "../src/discord/markdown.js";

describe("chunkMarkdownForDiscord", () => {
  it("returns empty array for blank input", () => {
    expect(chunkMarkdownForDiscord("   \n  ")).toEqual([]);
  });

  it("keeps short messages in a single chunk", () => {
    expect(chunkMarkdownForDiscord("Hello **T3 Code**!")).toEqual(["Hello **T3 Code**!"]);
  });

  it("splits long fenced code blocks while closing and reopening the language fence", () => {
    const codeLines = Array.from({ length: 40 }, (_, i) => `const line${i} = "value_${i}";`);
    const markdown = `Here is the patch:\n\`\`\`ts\n${codeLines.join("\n")}\n\`\`\`\nDone!`;

    const chunks = chunkMarkdownForDiscord(markdown, 300);
    expect(chunks.length).toBeGreaterThan(2);

    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(300);
      // Every chunk must have balanced ``` fences
      const fenceCount = (chunk.match(/```/g) ?? []).length;
      expect(fenceCount % 2).toBe(0);
    }

    // Middle chunk should reopen with ```ts
    expect(chunks[1]?.startsWith("```ts\n")).toBe(true);
  });

  it("formats status badges and truncates thread names cleanly", () => {
    expect(formatStatusBadge("running")).toContain("Working");
    expect(formatStatusBadge("waiting")).toContain("Waiting");
    expect(formatStatusBadge("failed")).toContain("Failed");
    expect(truncateForThreadName("a".repeat(120), 50)).toHaveLength(50);
  });

  it("renders t3-thread:// links as mentions of the mapped Discord thread", () => {
    setT3ThreadResolver((id) => (id === "mcp:abc" ? "123456789012345678" : undefined));
    try {
      expect(
        formatLinksForDiscord("[A](t3-thread://v2/env/mcp:abc) [B](t3-thread://v2/env/mcp:other)"),
      ).toBe("<#123456789012345678> **B**");
    } finally {
      setT3ThreadResolver(() => undefined);
    }
  });

  it("rewrites file://, absolute-path, and t3-thread:// links cleanly while preserving https and code", () => {
    const input = [
      "- [client.ts](file:///home/user/src/t3-discode/src/mcp/client.ts) — added helper",
      "- [bridge.ts](file:///home/user/src/bridge.ts#L10-L20) and [http.ts:42](/abs/path/http.ts:42)",
      "- See [My Thread](t3-thread://v2/env/thread-1) and [Docs](https://example.com)",
      "- Keep `inline [a.ts](file:///a.ts)` and ![img](/tmp/pic.png)",
      "```md",
      "[code.ts](file:///tmp/code.ts)",
      "```",
    ].join("\n");

    const out = formatLinksForDiscord(input);
    expect(out).toContain("- `client.ts` — added helper");
    expect(out).toContain("- `bridge.ts:10-20` and `http.ts:42`");
    expect(out).toContain("- See **My Thread** and [Docs](https://example.com)");
    expect(out).toContain("- Keep `inline [a.ts](file:///a.ts)` and ![img](/tmp/pic.png)");
    expect(out).toContain("[code.ts](file:///tmp/code.ts)");
  });

  it("builds dynamic Discord thread names with model and effort badges within 95 chars", () => {
    expect(
      buildDiscordThreadName({
        title: "Fix login bug",
        model: "claude-opus-5-5",
        effort: "ultrathink",
      }),
    ).toBe("Fix login bug [claude-opus-5-5 · ultrathink]");

    expect(
      buildDiscordThreadName({
        title: "Investigate checkout",
        model: "opencode/muse-ember-1.1-free",
        effort: "t3:default",
      }),
    ).toBe("Investigate checkout [muse-ember-1.1-free]");

    const longName = buildDiscordThreadName({
      title: "A".repeat(120),
      model: "gemini-4-neon",
      effort: "high",
    });
    expect(longName.length).toBeLessThanOrEqual(95);
    expect(longName.endsWith("[gemini-4-neon · high]")).toBe(true);
  });

  it("expands Discord #thread mentions and thread URLs into T3 thread references", () => {
    const map: Record<
      string,
      { t3ThreadId: string; baseTitle?: string; environmentId?: string; environmentLabel?: string }
    > = {
      "1493000000000000001": {
        t3ThreadId: "00000000-0000-4000-8000-000000000001",
        baseTitle: "Fix login bug",
      },
      "1493000000000000002": {
        t3ThreadId: "laptop-thread-42",
        baseTitle: "PixelGame fix",
        environmentId: "00000000-0000-4000-8000-000000000002",
        environmentLabel: "laptop",
      },
    };

    const input =
      "Compare <#1493000000000000001> with https://discord.com/channels/123456789012345678/1493000000000000002 and <#9999999999999999999>";
    const out = expandDiscordThreadMentions(input, (id) => map[id]);

    expect(out).toContain(
      '<#1493000000000000001> -> T3 thread "Fix login bug" | threadId: 00000000-0000-4000-8000-000000000001',
    );
    expect(out).toContain(
      '<#1493000000000000002> -> T3 thread "PixelGame fix" | threadId: laptop-thread-42 | environmentId: 00000000-0000-4000-8000-000000000002 (laptop)',
    );
    expect(out).not.toContain("9999999999999999999 ->");
  });

  it("formats tool and command traces with and without details", () => {
    expect(chunkToolTrace("💻 **Running command** (`npm test`)")).toEqual([
      "💻 **Running command** (`npm test`)",
    ]);

    const withDetail = chunkToolTrace("🔧 **Tool:** `read_file`", "line 1\nline 2");
    expect(withDetail).toEqual(["🔧 **Tool:** `read_file`\n>>> line 1\nline 2"]);
  });

  it("rewrites file:// links whose label is wrapped in inline backticks", () => {
    const input =
      "See [`src/discord/markdown.ts`](file:///home/user/src/t3-discode/src/discord/markdown.ts#L225-L255) and `[keep](file:///code)`.";
    expect(formatLinksForDiscord(input)).toBe(
      "See `src/discord/markdown.ts:225-255` and `[keep](file:///code)`.",
    );
  });

  it("chunks long thinking traces strictly under Discord character limits", () => {
    const longThinking = Array.from(
      { length: 40 },
      (_, i) => `Step ${i + 1}: Checking module configuration and verifying edge cases carefully.`,
    ).join("\n");
    const chunks = chunkThinkingTrace(longThinking, 500);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0]?.startsWith("💭 **Thinking**\n>>> ")).toBe(true);
    expect(chunks[1]?.startsWith("💭 **Thinking (cont.)**\n>>> ")).toBe(true);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(500);
    }

    // Paragraph breaks inside thinking traces must not emit bare ">" lines
    const multiPara = chunkThinkingTrace("Paragraph one.\n\nParagraph two.");
    expect(multiPara).toEqual(["💭 **Thinking**\n>>> Paragraph one.\n\nParagraph two."]);

    // Bare ">" lines in normal assistant Markdown (outside code fences) are stripped for Discord
    const assistantQuote = "> Line 1\n>\n> Line 2\n```md\n> keep\n>\n```";
    expect(formatLinksForDiscord(assistantQuote)).toBe(
      "> Line 1\n\n> Line 2\n```md\n> keep\n>\n```",
    );
  });

  it("translates GFM tables, H4-H6 headings, horizontal rules, and task checkboxes for Discord", () => {
    const input = [
      "Comparison: `multi-remote` vs `ExampleTool`",
      "",
      "| Capability | `multi-remote` (before) | `ExampleTool` (before) | After this update |",
      "|---|---|---|---|",
      "| **Global Mac hotkey** | Browser-bound | Native `a | b` | **ExampleTool** stays default |",
      "",
      "| Setting | Value |",
      "|---|---|",
      "| Timeout | `30s` |",
      "",
      "---",
      "",
      "#### 1. `ExampleTool` (Mac default)",
      "- [x] Shipped",
      "- [ ] Follow-up",
      "",
      "```md",
      "| keep | table |",
      "|---|---|",
      "| raw | pipes |",
      "#### keep heading",
      "---",
      "```",
    ].join("\n");

    const out = formatLinksForDiscord(input);

    // 4-column table converted to structured nested bullets without double-bolding
    expect(out).toContain("- **Global Mac hotkey**");
    expect(out).toContain("  - **`multi-remote` (before):** Browser-bound");
    expect(out).toContain("  - **`ExampleTool` (before):** Native `a | b`");
    expect(out).toContain("  - **After this update:** **ExampleTool** stays default");
    expect(out).not.toContain("|---|---|---|---|");

    // 2-column table converted to compact single-line bullet
    expect(out).toContain("- **Timeout** — `30s`");

    // Horizontal rule & H4 heading & checkboxes
    expect(out).toContain("────────────────────");
    expect(out).toContain("### 1. `ExampleTool` (Mac default)");
    expect(out).toContain("- ✅ Shipped");
    expect(out).toContain("- ☐ Follow-up");

    // Fenced code block preserved verbatim
    expect(out).toContain("```md\n| keep | table |\n|---|---|\n| raw | pipes |\n#### keep heading\n---\n```");
  });

  it("splits Markdown by horizontal-rule and box-drawing dividers outside code fences", () => {
    const input = [
      "Intro section",
      "",
      "---",
      "",
      "### Section 1",
      "```md",
      "---",
      "────────────────────",
      "```",
      "",
      "────────────────────",
      "---",
      "### Section 2",
      "***",
    ].join("\n");

    expect(splitMarkdownByDividers(input)).toEqual([
      "Intro section",
      "### Section 1\n```md\n---\n────────────────────\n```",
      "### Section 2",
    ]);
  });
});
