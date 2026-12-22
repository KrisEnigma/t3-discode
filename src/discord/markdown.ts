export const DISCORD_MAX_MESSAGE_LENGTH = 2000;

function splitMarkdownTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

const TABLE_SEPARATOR_REGEX = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;

function stripOuterBold(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("**") && trimmed.endsWith("**") && trimmed.length > 4) {
    const inner = trimmed.slice(2, -2);
    if (!inner.includes("**")) return inner.trim();
  }
  return trimmed;
}

/**
 * Converts GFM Markdown tables (which Discord cannot render) into clean bullet lists
 * that preserve inline formatting (bold, code, links) on both desktop and mobile.
 */
function convertMarkdownTablesForDiscord(segment: string): string {
  const lines = segment.split("\n");
  const out: string[] = [];

  for (let i = 0; i < lines.length; ) {
    const headerLine = lines[i]!;
    const sepLine = lines[i + 1];
    if (
      sepLine !== undefined &&
      headerLine.includes("|") &&
      !/^\s*>/.test(headerLine) &&
      TABLE_SEPARATOR_REGEX.test(sepLine)
    ) {
      const headers = splitMarkdownTableRow(headerLine);
      if (headers.length >= 2) {
        const rows: string[][] = [];
        let j = i + 2;
        while (j < lines.length) {
          const rowLine = lines[j]!;
          if (!rowLine.trim() || !rowLine.includes("|") || /^\s*>/.test(rowLine)) break;
          rows.push(splitMarkdownTableRow(rowLine));
          j++;
        }

        if (rows.length > 0) {
          for (const row of rows) {
            const firstCell = stripOuterBold(row[0] ?? "");
            if (headers.length === 2) {
              const secondCell = (row[1] ?? "").trim();
              if (firstCell && secondCell) {
                out.push(`- **${firstCell}** — ${secondCell}`);
              } else if (firstCell || secondCell) {
                out.push(`- ${firstCell || secondCell}`);
              }
            } else {
              if (firstCell) {
                out.push(`- **${firstCell}**`);
              }
              for (let c = 1; c < headers.length; c++) {
                const cellVal = (row[c] ?? "").trim();
                if (!cellVal) continue;
                const colHeader = stripOuterBold(headers[c] ?? `Column ${c + 1}`);
                out.push(`  - **${colHeader}:** ${cellVal}`);
              }
            }
          }
          i = j;
          continue;
        }
      }
    }

    out.push(headerLine);
    i++;
  }

  return out.join("\n");
}

const T3_THREAD_LINK_REGEX = /t3-thread:\/\/v2\/[^/\s)]+\/([^\s)]+)/gi;

let resolveT3Thread: (t3ThreadId: string) => string | undefined = () => undefined;

/** Lets `t3-thread://` links render as `<#id>` mentions of the mapped Discord thread. */
export function setT3ThreadResolver(resolver: typeof resolveT3Thread): void {
  resolveT3Thread = resolver;
}

/** T3 thread ids referenced by `t3-thread://` links in `text`. */
export function t3ThreadIdsInText(text: string): string[] {
  return Array.from(text.matchAll(T3_THREAD_LINK_REGEX), (match) => match[1]!);
}

/**
 * Rewrites Markdown constructs that Discord cannot render natively (non-HTTP links like
 * `file:///...`, `/abs/path/...`, `t3-thread://...`; GFM tables; `####`-`######` headings;
 * `---` horizontal rules; task checkboxes; bare `>` lines) while leaving `http(s)` links,
 * fenced code blocks, inline code, and `![...](...)` embeds intact.
 */
export function formatLinksForDiscord(text: string): string {
  // Split out fenced code blocks so we never rewrite code samples.
  // Inside normal text, match inline code spans before Markdown links in a single pass
  // so `[keep](file:///code)` is preserved while [`label`](file:///path) is rewritten.
  const segments = text.split(/(```[\s\S]*?```)/g);
  return segments
    .map((seg, idx) => {
      // Odd indices are captured fenced code blocks
      if (idx % 2 === 1) return seg;
      // 1. Rewrite non-HTTP Markdown links first so table cells & headings get clean labels
      const rewrittenLinks = seg.replace(
        /(`[^`\n]+`|(?<!!)\[([^\]]+)\]\(([^)\s]+)\))/g,
        (full, _whole: string, rawLabel?: string, rawTarget?: string) => {
          if (rawLabel === undefined || rawTarget === undefined) {
            return full;
          }
          if (/^https?:\/\//i.test(rawTarget) || /^mailto:/i.test(rawTarget)) {
            return full;
          }
          const label = rawLabel.replace(/^`+|`+$/g, "").trim();
          if (!label) return full;

          if (/^t3-thread:\/\//i.test(rawTarget)) {
            const [t3ThreadId] = t3ThreadIdsInText(rawTarget);
            const discordThreadId = t3ThreadId ? resolveT3Thread(t3ThreadId) : undefined;
            return discordThreadId ? `<#${discordThreadId}>` : `**${label}**`;
          }

          if (/^file:\/\//i.test(rawTarget) || /^\/[^/]/.test(rawTarget) || /^[A-Za-z]:[\\/]/.test(rawTarget)) {
            const lineMatch = rawTarget.match(/#L(\d+)(?:-L?(\d+))?$/);
            const hasLineInLabel = /:\d+/.test(label);
            const lineSuffix =
              lineMatch && !hasLineInLabel
                ? `:${lineMatch[1]}${lineMatch[2] ? `-${lineMatch[2]}` : ""}`
                : "";
            return `\`${label}${lineSuffix}\``;
          }

          return full;
        },
      );
      // 2. Convert GFM tables into Discord-friendly bullet lists
      const withTables = convertMarkdownTablesForDiscord(rewrittenLinks);
      // 3. Normalize Discord-unsupported Markdown syntax outside code fences:
      //    - bare ">" lines (Discord prints literal ">")
      //    - H4-H6 headings (Discord only supports #, ##, ###)
      //    - horizontal rules "---", "***", "___"
      //    - task list checkboxes "- [ ]" / "- [x]"
      return withTables
        .replace(/^[ \t]*>[ \t]*$/gm, "")
        .replace(/^([ \t]*)#{4,6}[ \t]+(.+)$/gm, "$1### $2")
        .replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, "────────────────────")
        .replace(/^([ \t]*[-*])[ \t]+\[ \][ \t]+/gm, "$1 ☐ ")
        .replace(/^([ \t]*[-*])[ \t]+\[[xX]\][ \t]+/gm, "$1 ✅ ");
    })
    .join("");
}

const DIVIDER_LINE_REGEX = /^[ \t]*(?:-{3,}|\*{3,}|_{3,}|─{3,}|━{3,}|═{3,})[ \t]*$/;

/**
 * Splits a Markdown message into top-level sections separated by horizontal-rule
 * divider lines (`---`, `***`, `___`, `────…`) outside fenced code blocks, so
 * callers can emit real native Discord Separators between full-width sections.
 */
export function splitMarkdownByDividers(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const sections: string[] = [];
  let current: string[] = [];
  let inFence = false;

  const flush = (): void => {
    const joined = current.join("\n").trim();
    if (joined) sections.push(joined);
    current = [];
  };

  for (const line of lines) {
    if (/^[ \t]*```/.test(line)) {
      inFence = !inFence;
      current.push(line);
      continue;
    }
    if (!inFence && DIVIDER_LINE_REGEX.test(line)) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return sections;
}

/**
 * Splits a Markdown response into Discord-safe chunks (<= maxLength),
 * preserving fenced code blocks across chunk boundaries by closing
 * open fences at the end of a chunk and reopening them in the next.
 */
export function chunkMarkdownForDiscord(
  text: string,
  maxLength = DISCORD_MAX_MESSAGE_LENGTH,
): string[] {
  const normalized = formatLinksForDiscord(text).trim();
  if (!normalized) return [];
  if (normalized.length <= maxLength) return [normalized];

  const chunks: string[] = [];
  const lines = normalized.split("\n");
  let current = "";
  let openFenceLang: string | null = null;

  const updateFenceState = (line: string, currentLang: string | null): string | null => {
    const match = line.match(/^```([^\s`]*)/);
    if (!match) return currentLang;
    if (currentLang === null) {
      return match[1] ?? "";
    }
    return null;
  };

  const flush = (): void => {
    let out = current.trimEnd();
    if (openFenceLang !== null) {
      out += "\n```";
    }
    if (out.trim()) {
      chunks.push(out);
    }
    current = openFenceLang !== null ? `\`\`\`${openFenceLang}\n` : "";
  };

  // Reserve room for closing a code fence if needed
  const closingReserve = 5; // "\n```"

  for (const line of lines) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length + closingReserve <= maxLength) {
      current = candidate;
      openFenceLang = updateFenceState(line, openFenceLang);
      continue;
    }

    if (current.trim().length > 0 && current !== (openFenceLang !== null ? `\`\`\`${openFenceLang}\n` : "")) {
      flush();
    }

    // If a single line still exceeds maxLength, hard-split it safely
    let remaining = line;
    const prefixLen = current.length;
    const effectiveMax = Math.max(100, maxLength - closingReserve - prefixLen);
    if (remaining.length > effectiveMax) {
      while (remaining.length > 0) {
        const avail = Math.max(100, maxLength - closingReserve - current.length);
        const slice = remaining.slice(0, avail);
        remaining = remaining.slice(avail);
        current = current ? `${current}${current.endsWith("\n") ? "" : "\n"}${slice}` : slice;
        if (remaining.length > 0) {
          flush();
        }
      }
      openFenceLang = updateFenceState(line, openFenceLang);
    } else {
      current = current ? `${current}${current.endsWith("\n") ? "" : "\n"}${remaining}` : remaining;
      openFenceLang = updateFenceState(line, openFenceLang);
    }
  }

  if (current.trim().length > 0) {
    let out = current.trimEnd();
    if (openFenceLang !== null && !out.endsWith("```")) {
      out += "\n```";
    }
    chunks.push(out);
  }

  return chunks;
}

export function formatStatusBadge(status?: string): string {
  switch ((status ?? "unknown").toLowerCase()) {
    case "running":
    case "starting":
    case "preparing":
      return "🟡 Working";
    case "queued":
      return "🟠 Queued";
    case "waiting":
      return "🔔 Waiting for input/approval";
    case "completed":
    case "idle":
      return "🟢 Completed";
    case "interrupted":
    case "cancelled":
      return "⛔ Stopped";
    case "failed":
      return "🔴 Failed";
    default:
      return `⚪ ${status ?? "Unknown"}`;
  }
}

export function truncateForThreadName(input: string, maxLen = 90): string {
  const cleaned = input.replace(/\s+/g, " ").trim();
  if (!cleaned) return "T3 Code Session";
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`;
}

export function formatModelEffortBadge(model?: string, effort?: string): string {
  const cleanModel = model?.replace(/^opencode\//i, "").trim();
  const cleanEffort = effort && effort !== "t3:default" ? effort.trim() : undefined;
  if (!cleanModel && !cleanEffort) return "";
  if (cleanModel && cleanEffort) return `[${cleanModel} · ${cleanEffort}]`;
  return `[${cleanModel ?? cleanEffort}]`;
}

export type DiscordThreadStatusEmoji =
  | "working"
  | "delegating"
  | "waiting"
  | "idle"
  | "failed"
  | "stopped";

const THREAD_STATUS_PREFIX_REGEX = /^(?:🔄|🤖|⏳|✅|❌|⛔)\s+/u;

export function formatThreadStatusPrefix(status?: DiscordThreadStatusEmoji): string {
  switch (status) {
    case "working":
      return "🔄 ";
    case "delegating":
      return "🤖 ";
    case "waiting":
      return "⏳ ";
    case "idle":
      return "✅ ";
    case "failed":
      return "❌ ";
    case "stopped":
      return "⛔ ";
    default:
      return "";
  }
}

export function stripThreadStatusPrefix(title: string): string {
  return title.replace(THREAD_STATUS_PREFIX_REGEX, "").trim();
}

/**
 * Builds a Discord thread name (<= 95 chars) with the `[model · effort]` badge
 * intact while truncating the title if needed. Only `failed` keeps a `❌ `
 * prefix; all other status emoji prefixes are omitted (and legacy prefixes are
 * stripped) so normal turn transitions do not flood threads with rename notices.
 */
export function buildDiscordThreadName(params: {
  title?: string;
  model?: string;
  effort?: string;
  status?: DiscordThreadStatusEmoji;
  maxLen?: number;
}): string {
  const maxLen = params.maxLen ?? 95;
  const prefix = params.status === "failed" ? formatThreadStatusPrefix("failed") : "";
  const badge = formatModelEffortBadge(params.model, params.effort);
  const cleanedTitle = stripThreadStatusPrefix((params.title ?? "").replace(/\s+/g, " ").trim());
  const rawTitle = cleanedTitle || "T3 Code Session";
  if (!badge) {
    const available = Math.max(12, maxLen - prefix.length);
    return `${prefix}${truncateForThreadName(rawTitle, available)}`.slice(0, maxLen);
  }
  const availableForTitle = Math.max(12, maxLen - prefix.length - badge.length - 1);
  const clippedTitle = truncateForThreadName(rawTitle, availableForTitle);
  return `${prefix}${clippedTitle} ${badge}`.slice(0, maxLen);
}

export interface ThreadMentionTarget {
  t3ThreadId: string;
  baseTitle?: string;
  environmentId?: string;
  environmentLabel?: string;
}

/**
 * Resolves Discord `#thread` mentions (`<#id>`) and Discord thread URLs into
 * T3 Code `threadId` (and `environmentId` when remote) annotations appended
 * to the outgoing prompt so the T3 Code agent can read them via `t3_thread_read`.
 */
export function expandDiscordThreadMentions(
  text: string,
  lookup: (discordThreadId: string) => ThreadMentionTarget | undefined,
): string {
  const refs: string[] = [];
  const seen = new Set<string>();
  const mentionRegex =
    /(?:<#(\d{17,20})>|https?:\/\/(?:ptb\.|canary\.)?discord\.com\/channels\/\d+\/(\d{17,20})(?:\/\d+)?)/g;

  for (const match of text.matchAll(mentionRegex)) {
    const discordId = match[1] ?? match[2];
    if (!discordId || seen.has(discordId)) continue;
    const binding = lookup(discordId);
    if (!binding) continue;
    seen.add(discordId);
    const titlePart = binding.baseTitle ? ` "${binding.baseTitle}"` : "";
    const envPart = binding.environmentId
      ? ` | environmentId: ${binding.environmentId}${binding.environmentLabel ? ` (${binding.environmentLabel})` : ""}`
      : "";
    refs.push(
      `- <#${discordId}> -> T3 thread${titlePart} | threadId: ${binding.t3ThreadId}${envPart}`,
    );
  }

  if (refs.length === 0) return text;
  return `${text}\n\n[Referenced T3 Code threads (use t3_thread_read with these IDs):\n${refs.join("\n")}\n]`;
}

/**
 * Formats a thinking/reasoning trace into one or more Discord-safe quoted messages
 * (strictly <= 1900 chars each, well within Discord's 2000-char limit).
 */
export function chunkThinkingTrace(text: string, maxLen = 1900): string[] {
  return chunkQuotedTrace(text, "💭 **Thinking**\n", "💭 **Thinking (cont.)**\n", maxLen);
}

/**
 * Formats a tool or command execution trace into one or more Discord-safe quoted messages.
 */
export function chunkToolTrace(label: string, detail?: string, maxLen = 1900): string[] {
  const trimmedDetail = detail?.trim();
  if (!trimmedDetail) {
    return [label.slice(0, maxLen)];
  }
  return chunkQuotedTrace(trimmedDetail, `${label}\n`, `${label} (cont.)\n`, maxLen);
}

function chunkQuotedTrace(
  text: string,
  headerFirst: string,
  headerCont: string,
  maxLen = 1900,
): string[] {
  const cleaned = formatLinksForDiscord(text)
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!cleaned) return [];

  const chunks: string[] = [];
  const rawLines = cleaned.split("\n");

  let header = `${headerFirst}>>> `;
  let current = header;

  const flush = (): void => {
    const out = current.trimEnd();
    if (out.length > header.trimEnd().length) {
      chunks.push(out);
    }
    header = `${headerCont}>>> `;
    current = header;
  };

  for (const rawLine of rawLines) {
    let remaining = rawLine;
    // Preserve clean paragraph break inside >>> multi-line blockquote (no bare ">")
    if (!remaining) {
      if (current === header) continue;
      if (current.length + 1 <= maxLen) {
        current += "\n";
      } else {
        flush();
      }
      continue;
    }

    while (remaining.length > 0) {
      const avail = maxLen - current.length - 1; // "\n"
      if (avail < 40) {
        flush();
        continue;
      }
      if (remaining.length <= avail) {
        current += `${remaining}\n`;
        remaining = "";
      } else {
        // Prefer breaking on a space when possible
        let breakAt = remaining.lastIndexOf(" ", avail);
        if (breakAt < Math.floor(avail * 0.5)) breakAt = avail;
        current += `${remaining.slice(0, breakAt).trimEnd()}\n`;
        remaining = remaining.slice(breakAt).trimStart();
        flush();
      }
    }
  }

  if (current.trimEnd().length > header.trimEnd().length) {
    chunks.push(current.trimEnd());
  }

  return chunks;
}
