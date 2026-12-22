import path from "node:path";
import {
  AttachmentBuilder,
  ContainerBuilder,
  FileBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  type ActionRowBuilder,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import { chunkMarkdownForDiscord, formatLinksForDiscord } from "./markdown.js";

export const TRACE_CONTAINER_ACCENT = 0x3b3d44; // subtle muted slate for behind-the-scenes work
export const WORKING_CONTAINER_ACCENT = 0xfee75c; // warm amber for active work
export const DELEGATING_CONTAINER_ACCENT = 0x5865f2; // blurple when subagents are running

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

export function formatWorkedDuration(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export type TodoStepStatus = "completed" | "running" | "pending" | "failed" | "skipped";

export interface ParsedTodoStep {
  status: TodoStepStatus;
  title: string;
}

function normalizeTodoStatus(raw: string): TodoStepStatus {
  const s = raw.trim().toLowerCase();
  if (s === "completed" || s === "done" || s === "x" || s === "✓") return "completed";
  if (s === "running" || s === "in_progress" || s === "in-progress" || s === "active" || s === "~") {
    return "running";
  }
  if (s === "failed" || s === "error" || s === "!") return "failed";
  if (s === "skipped" || s === "cancelled" || s === "canceled" || s === "-") return "skipped";
  return "pending";
}

export function parseTodoListSteps(text: string): ParsedTodoStep[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  // Fallback for JSON-encoded step arrays if emitted by a provider
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { steps?: unknown }).steps)
          ? (parsed as { steps: unknown[] }).steps
          : parsed && typeof parsed === "object" && Array.isArray((parsed as { todos?: unknown }).todos)
            ? (parsed as { todos: unknown[] }).todos
            : null;
      if (arr && arr.length > 0) {
        const out: ParsedTodoStep[] = [];
        for (const entry of arr) {
          if (!entry || typeof entry !== "object") continue;
          const rec = entry as Record<string, unknown>;
          const title = String(rec.title ?? rec.content ?? rec.step ?? rec.text ?? "")
            .replace(/\s+/g, " ")
            .trim();
          if (!title) continue;
          out.push({
            status: normalizeTodoStatus(String(rec.status ?? "pending")),
            title,
          });
        }
        if (out.length > 0) return out;
      }
    } catch {
      // Fall through to line-based parsing (standard T3 `[status] title` format)
    }
  }

  const steps: ParsedTodoStep[] = [];
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Standard T3 Code format: `[completed] Step title` / `[running] ...` / `[pending] ...`
    const bracketMatch = line.match(/^\[([a-zA-Z0-9_\- !~✓]+)\]\s+(.+)$/);
    if (bracketMatch) {
      const title = bracketMatch[2]!.replace(/\s+/g, " ").trim();
      if (title) {
        steps.push({ status: normalizeTodoStatus(bracketMatch[1]!), title });
      }
      continue;
    }
    // Markdown checkbox fallback: `- [x] Step title` / `- [ ] Step title`
    const mdMatch = line.match(/^[-*]\s+\[([ xX~!\-])\]\s+(.+)$/);
    if (mdMatch) {
      const title = mdMatch[2]!.replace(/\s+/g, " ").trim();
      if (title) {
        steps.push({ status: normalizeTodoStatus(mdMatch[1]!), title });
      }
      continue;
    }
    steps.push({ status: "pending", title: line.replace(/\s+/g, " ") });
  }
  return steps;
}

export function formatTodoListTrace(text: string, maxLen = 3500): string | undefined {
  const steps = parseTodoListSteps(text);
  if (steps.length === 0) return undefined;

  const doneCount = steps.filter((s) => s.status === "completed").length;
  const totalCount = steps.length;
  const activeStep = steps.find((s) => s.status === "running");
  const allCompleted = doneCount === totalCount;
  const hasFailure = steps.some((s) => s.status === "failed");

  const headerIcon = allCompleted ? "✅" : hasFailure ? "⚠️" : "📋";
  const activeSuffix = activeStep
    ? ` · *${activeStep.title.replace(/\*/g, "\\*")}*`
    : "";
  const header = `${headerIcon} **Tasks ${doneCount}/${totalCount}**${activeSuffix}`;

  const lines: string[] = [header];
  for (const step of steps) {
    const safeTitle = step.title.replace(/\*/g, "\\*");
    if (step.status === "completed") {
      lines.push(`-# ✓ ${safeTitle}`);
    } else if (step.status === "running") {
      lines.push(`-# ◉ **${safeTitle}**`);
    } else if (step.status === "failed") {
      lines.push(`-# ❌ ${safeTitle}`);
    } else if (step.status === "skipped") {
      lines.push(`-# ⊘ ~~${safeTitle}~~`);
    } else {
      lines.push(`-# ○ ${safeTitle}`);
    }
  }

  let joined = lines.join("\n");
  if (joined.length > maxLen) {
    joined = `${joined.slice(0, maxLen - 1)}…`;
  }
  return joined;
}

/**
 * Formats thinking/reasoning text as quiet muted Discord subtext (`-# ...`)
 * inside a recessed Components V2 trace container so behind-the-scenes work
 * stays clearly distinct from full-width final replies.
 */
export function chunkMutedThinkingTrace(text: string, maxLen = 3500): string[] {
  const cleaned = formatLinksForDiscord(text)
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!cleaned) return [];

  const formattedLines: string[] = [];
  let inCodeFence = false;
  for (const rawLine of cleaned.split("\n")) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      inCodeFence = !inCodeFence;
      formattedLines.push(rawLine);
      continue;
    }
    if (inCodeFence || trimmed.length === 0) {
      formattedLines.push(rawLine);
    } else if (trimmed.startsWith("-# ")) {
      formattedLines.push(rawLine);
    } else {
      // Strip leading blockquote markers or headings that don't combine cleanly with `-#`
      const stripped = rawLine.replace(/^[ \t]*(?:>+[ \t]*|#{1,6}[ \t]+)/, "");
      formattedLines.push(`-# ${stripped}`);
    }
  }

  const chunks: string[] = [];
  let header = "-# 💭 **Thought**\n";
  let current = header;

  const flush = (): void => {
    const out = current.trimEnd();
    if (out.length > header.trimEnd().length) {
      chunks.push(out);
    }
    header = "-# 💭 **Thought (cont.)**\n";
    current = header;
  };

  for (const line of formattedLines) {
    const piece = current.endsWith("\n") ? line : `\n${line}`;
    if (current.length + piece.length > maxLen && current.length > header.length) {
      flush();
    }
    if (line.length > maxLen - header.length) {
      // Split an unusually long single line cleanly
      let rem = line;
      while (rem.length > maxLen - header.length) {
        const cap = maxLen - current.length - 1;
        if (cap <= 20) {
          flush();
          continue;
        }
        const slice = rem.slice(0, cap);
        current += (current.endsWith("\n") ? "" : "\n") + slice;
        flush();
        rem = rem.slice(cap).trimStart();
        if (rem && !inCodeFence && !rem.startsWith("-# ")) {
          rem = `-# ${rem}`;
        }
      }
      if (rem) {
        current += (current.endsWith("\n") ? "" : "\n") + rem;
      }
    } else {
      current += current.endsWith("\n") ? line : `\n${line}`;
    }
  }

  if (current.trimEnd().length > header.trimEnd().length) {
    chunks.push(current.trimEnd());
  }
  return chunks;
}

export function sanitizeAttachmentFilename(rawName: string, fallbackIndex: number): string {
  const base = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!base || base === "." || base === "..") {
    return `attachment-${fallbackIndex + 1}`;
  }
  return base.slice(0, 100);
}

export function buildDividerSeparatorPayload(): {
  components: SeparatorBuilder[];
  flags: number;
} {
  return {
    components: [new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications,
  };
}

export function buildTraceContainerPayload(params: {
  text: string;
  files?: AttachmentBuilder[];
  accentColor?: number;
  silent?: boolean;
  includeFlags?: boolean;
}): {
  components: ContainerBuilder[];
  files?: AttachmentBuilder[];
  flags?: number;
} {
  const container = new ContainerBuilder()
    .setAccentColor(params.accentColor ?? TRACE_CONTAINER_ACCENT)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(params.text));

  const normalizedFiles: AttachmentBuilder[] = [];
  if (params.files && params.files.length > 0) {
    const imageItems: MediaGalleryItemBuilder[] = [];
    const nonImageNames: string[] = [];

    params.files.slice(0, 10).forEach((att, idx) => {
      const safeName = sanitizeAttachmentFilename(att.name ?? `file-${idx + 1}.bin`, idx);
      att.setName(safeName);
      normalizedFiles.push(att);
      const ext = path.extname(safeName).toLowerCase();
      if (IMAGE_EXTS.has(ext)) {
        imageItems.push(new MediaGalleryItemBuilder().setURL(`attachment://${safeName}`));
      } else {
        nonImageNames.push(safeName);
      }
    });

    if (imageItems.length > 0) {
      container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(...imageItems));
    }
    for (const fileName of nonImageNames) {
      container.addFileComponents(new FileBuilder().setURL(`attachment://${fileName}`));
    }
  }

  const flags =
    params.includeFlags === false
      ? undefined
      : MessageFlags.IsComponentsV2 | (params.silent !== false ? MessageFlags.SuppressNotifications : 0);

  return {
    components: [container],
    ...(normalizedFiles.length > 0 ? { files: normalizedFiles } : {}),
    ...(flags !== undefined ? { flags } : {}),
  };
}

export function buildStatusContainerPayload(params: {
  previewBody: string;
  isDelegating?: boolean;
  actionRow: ActionRowBuilder<MessageActionRowComponentBuilder>;
  includeFlags?: boolean;
}): {
  components: ContainerBuilder[];
  flags?: number;
} {
  const container = new ContainerBuilder()
    .setAccentColor(params.isDelegating ? DELEGATING_CONTAINER_ACCENT : WORKING_CONTAINER_ACCENT)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(params.previewBody))
    .addActionRowComponents(params.actionRow as never);

  const flags =
    params.includeFlags === false
      ? undefined
      : MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications;

  return {
    components: [container],
    ...(flags !== undefined ? { flags } : {}),
  };
}

export interface FinalResponsePayload {
  components: Array<
    | SeparatorBuilder
    | TextDisplayBuilder
    | MediaGalleryBuilder
    | FileBuilder
    | ActionRowBuilder<MessageActionRowComponentBuilder>
  >;
  files?: AttachmentBuilder[];
  flags: number;
  reply?: { messageReference: string; failIfNotExists?: boolean };
  allowedMentions?: { repliedUser?: boolean };
}

/**
 * Builds Components V2 message payload(s) for a final assistant reply:
 * - Optional native 1px Discord Separator + muted `Worked for ...` header when preceded by traces
 * - Full-width, full-brightness Markdown TextDisplay with 3,700-char V2 chunks
 * - Native MediaGallery / File components for embedded local media
 * - Trailing action row (Done / Model / Queue)
 */
export function buildFinalResponseV2Payloads(params: {
  text: string;
  workedForMs?: number;
  showSeparator?: boolean;
  filePaths?: string[];
  actionRows?: ActionRowBuilder<MessageActionRowComponentBuilder>[];
  suppressNotifications?: boolean;
  replyToMessageId?: string;
}): FinalResponsePayload[] {
  const chunks = chunkMarkdownForDiscord(params.text, 3700);
  const attachments: Array<{ builder: AttachmentBuilder; name: string; isImage: boolean }> = [];
  const usedNames = new Set<string>();

  for (let idx = 0; idx < (params.filePaths ?? []).slice(0, 10).length; idx++) {
    const filePath = params.filePaths![idx]!;
    let safeName = sanitizeAttachmentFilename(filePath, idx);
    if (usedNames.has(safeName)) {
      const ext = path.extname(safeName);
      const stem = safeName.slice(0, safeName.length - ext.length);
      safeName = `${stem}-${idx + 1}${ext}`;
    }
    usedNames.add(safeName);
    attachments.push({
      builder: new AttachmentBuilder(filePath, { name: safeName }),
      name: safeName,
      isImage: IMAGE_EXTS.has(path.extname(safeName).toLowerCase()),
    });
  }

  const buildMediaComponents = (): Array<MediaGalleryBuilder | FileBuilder> => {
    const out: Array<MediaGalleryBuilder | FileBuilder> = [];
    const imgItems = attachments
      .filter((a) => a.isImage)
      .map((a) => new MediaGalleryItemBuilder().setURL(`attachment://${a.name}`));
    if (imgItems.length > 0) {
      out.push(new MediaGalleryBuilder().addItems(...imgItems));
    }
    for (const file of attachments.filter((a) => !a.isImage)) {
      out.push(new FileBuilder().setURL(`attachment://${file.name}`));
    }
    return out;
  };

  const replyOpts = params.replyToMessageId
    ? {
        reply: { messageReference: params.replyToMessageId, failIfNotExists: false },
        allowedMentions: { repliedUser: false },
      }
    : {};

  // Media-only reply
  if (chunks.length === 0 && attachments.length > 0) {
    const comps: FinalResponsePayload["components"] = [];
    if (params.showSeparator) {
      comps.push(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Large),
      );
      if (params.workedForMs && params.workedForMs >= 2000) {
        comps.push(
          new TextDisplayBuilder().setContent(`-# Worked for ${formatWorkedDuration(params.workedForMs)}`),
        );
      }
    }
    comps.push(...buildMediaComponents());
    if (params.actionRows && params.actionRows.length > 0) {
      comps.push(...params.actionRows);
    }
    return [
      {
        components: comps,
        files: attachments.map((a) => a.builder),
        flags:
          MessageFlags.IsComponentsV2 |
          (params.suppressNotifications ? MessageFlags.SuppressNotifications : 0),
        ...replyOpts,
      },
    ];
  }

  const payloads: FinalResponsePayload[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const isFirst = i === 0;
    const isLast = i === chunks.length - 1;
    const silent = Boolean(params.suppressNotifications) || i > 0;
    const comps: FinalResponsePayload["components"] = [];

    if (isFirst && params.showSeparator) {
      comps.push(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Large),
      );
      if (params.workedForMs && params.workedForMs >= 2000) {
        comps.push(
          new TextDisplayBuilder().setContent(`-# Worked for ${formatWorkedDuration(params.workedForMs)}`),
        );
      }
    }

    comps.push(new TextDisplayBuilder().setContent(chunks[i]!));

    if (isLast && attachments.length > 0) {
      comps.push(...buildMediaComponents());
    }
    if (isLast && params.actionRows && params.actionRows.length > 0) {
      comps.push(...params.actionRows);
    }

    payloads.push({
      components: comps,
      ...(isLast && attachments.length > 0 ? { files: attachments.map((a) => a.builder) } : {}),
      flags: MessageFlags.IsComponentsV2 | (silent ? MessageFlags.SuppressNotifications : 0),
      ...(isFirst ? replyOpts : {}),
    });
  }

  return payloads;
}
