import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { readRemoteFile, writeRemoteSecret, writeRemoteUpload } from "./remote-files.js";
import {
  buildSecretRequestModal,
  buildSecretRequestRow,
  extractSecretRequests,
  formatSecretAnswer,
  formatSecretDecline,
  formatSecretRequestCard,
  readSecretRequestValues,
  type SecretRequest,
  type SecretRequestState,
} from "./secret-request.js";
import { extractSentToUser } from "./send-to-user.js";
import { buildHelpText } from "./help.js";
import {
  UPDATE_CONFIRMATION,
  buildUpdateRow,
  formatUpdateReport,
  runUpdateCommand,
} from "./update.js";
import {
  buildLogsRequest,
  buildMergeRequest,
  buildMergeRow,
  buildRerunRequest,
  formatMergeConfirmation,
  mergeBlocker,
  pickPullRequest,
  pullRequestName,
  type MergeMethod,
  type PrMergeDraft,
} from "./pr-merge.js";
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  MessageType,
  Partials,
  SnowflakeUtil,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type AutocompleteInteraction,
  type Attachment,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ForumChannel,
  type Message,
  type MessageActionRowComponentBuilder,
  type MessageReaction,
  type ModalSubmitInteraction,
  type PartialMessageReaction,
  type PartialUser,
  type StringSelectMenuInteraction,
  type TextChannel,
  type ThreadChannel,
  type User,
} from "discord.js";
import type { BotConfig } from "../config.js";
import type { Logger } from "../logger.js";
import type {
  T3EnvironmentLink,
  T3McpClient,
  T3PendingBackgroundTask,
  T3Project,
  T3ProviderCapability,
  T3ThreadMessageItem,
  T3ThreadReadResult,
  T3ThreadSummary,
} from "../mcp/client.js";
import type { McpEventOccurrence, T3MilestoneEventType } from "../mcp/events.js";
import type { StateStore, ThreadBinding, ThreadStatusKind } from "../state/store.js";
import {
  DEFAULT_AUTO_RESUME_PROMPT,
  DEFAULT_RESUME_BUFFER_MS,
  detectUsageLimit,
  formatDiscordTimestamp,
  parseResumeWhenInput,
} from "./auto-resume.js";
import {
  extractDiscordMessagePayload,
  formatDiscordReplyContext,
} from "./forwarded-message.js";
import {
  KNOWN_BUILTIN_SLASH_COMMANDS,
  discoverCustomCommands,
  resolveExplicitSlashCommand,
  resolveSlashCommandShorthand,
} from "./custom-commands.js";
import {
  buildDiscordThreadName,
  chunkMarkdownForDiscord,
  chunkThinkingTrace,
  expandDiscordThreadMentions,
  formatLinksForDiscord,
  setT3ThreadResolver,
  t3ThreadIdsInText,
  formatStatusBadge,
  splitMarkdownByDividers,
  stripThreadStatusPrefix,
} from "./markdown.js";
import {
  EFFORT_OPTION_KEYS,
  PICKER_CUSTOM_ID_PREFIX,
  PROVIDER_FILTER_ALL,
  buildCompletedTurnActionRow,
  buildDashboardRefreshRow,
  buildModelCatalog,
  buildNewThreadModal,
  buildQuestionButtonRows,
  buildQueueActionRows,
  buildQuickQueueModal,
  buildResumeLaterModal,
  buildScheduleActionRows,
  buildScheduledResumeCancelRow,
  buildSecretModal,
  buildStopButtonRow,
  buildUsageLimitActionRow,
  cycleExtraOptionValue,
  decodeModelKey,
  encodeModelKey,
  findCatalogEntry,
  pickEffortForEntry,
  renderModelSwitcher,
  renderNewThreadPicker,
  resolveInitialSelection,
  sanitizeExtraOptionsForEntry,
  type InspectSubagentButtonSpec,
  type ModelCatalogEntry,
  type ModelSwitchDraft,
  type NewThreadDraft,
  type PendingQuestionDraft,
  type QueueActionDraft,
  type ScheduleActionDraft,
} from "./new-thread-picker.js";
import {
  buildOpsDashboardEmbed,
  formatMachineMetrics,
  formatOpsInboxAlert,
  formatProjectChannelName,
  normalizeEnvLinkStatus,
  shouldSuppressOpsInboxNotification,
  type OpsEnvironmentStatus,
  type OpsInboxAlert,
} from "./ops.js";
import {
  buildDividerSeparatorPayload,
  buildStatusContainerPayload,
  buildTraceContainerPayload,
  chunkMutedThinkingTrace,
  DELEGATING_CONTAINER_ACCENT,
  formatTodoListTrace,
  formatWorkedDuration,
  parseTodoListSteps,
  TRACE_CONTAINER_ACCENT,
} from "./v2-layout.js";
import {
  buildHtmlArtifactCaption,
  buildHtmlArtifactFallbackMessage,
  buildT3WebThreadUrl,
  extractHtmlRenderSpec,
  isHtmlPreviewToolName,
  isHtmlRenderToolName,
  isInteractiveHtmlArtifact,
  looksLikeTruncatedHtmlRenderTrace,
  prepareHtmlForRender,
  renderHtmlToPng,
  resolveHtmlArtifactContent,
  slugifyArtifactFilename,
  type HtmlRenderSpec,
} from "./html-renderer.js";

type ProjectChannel = TextChannel | ForumChannel;

function isProjectChannel(
  ch: unknown,
): ch is ProjectChannel {
  if (!ch || typeof ch !== "object" || !("type" in ch)) return false;
  const type = (ch as { type: ChannelType }).type;
  return type === ChannelType.GuildText || type === ChannelType.GuildForum;
}

/**
 * Auto-discovered T3 Code threads start silent so T3-side activity is mirrored
 * without push notifications or pings until the user writes from Discord.
 */
export function isThreadSilent(
  binding: Pick<ThreadBinding, "silent" | "createdByUserId">,
): boolean {
  if (typeof binding.silent === "boolean") return binding.silent;
  return binding.createdByUserId === "auto";
}

const SILENT_MENTION_GUARD = { allowedMentions: { parse: [] } };
import { checkDiscordAccess, sanitizeErrorForDiscord } from "./security.js";
import { isLocalEnvInput, localEnvHeading, localEnvLabel, localEnvTag } from "./local-env.js";
import { buildUsageReport, fetchLiveUsageLimitLines } from "./usage.js";
import {
  DEFAULT_FALLBACK_THREAD_TITLE,
  DEFAULT_PENDING_THREAD_TITLE,
  deriveFallbackThreadTitle,
  isPlaceholderThreadTitle,
} from "./thread-title.js";
import {
  formatVoiceTranscriptEcho,
  formatVoiceTranscriptForAgent,
  selectVoiceAttachments,
  VoiceTranscriber,
} from "./voice.js";

interface IncomingDiscordAttachment {
  id: string;
  name?: string | null;
  contentType?: string | null;
  size: number;
  url: string;
}

interface VoiceTranscriptEntry {
  text: string;
  provider: "scribe" | "whisper";
  filename: string;
}

interface PreparedVoiceAttachments {
  transcripts: VoiceTranscriptEntry[];
  voiceAttachmentIds: Set<string>;
}

interface ActiveTurnTracker {
  discordThreadId: string;
  t3ThreadId: string;
  statusMessage?: Message;
  userMessage?: Message;
  replyToMessageId?: string;
  timer?: NodeJS.Timeout;
  startedAt: number;
  lastTypingAt?: number;
  lastPreviewHash?: string;
  activityCursor: number;
  thinkingMessages: Map<string, Message[]>;
  thinkingTextCache: Map<string, string>;
  hydratedItemTexts: Map<string, string>;
  attachedImageKeys: Set<string>;
  completedTraceKeys: Set<string>;
  deliveredAssistantKeys: Set<string>;
  deliveredAssistantPositions: Set<number>;
  lastAssistantMessage?: Message;
  announceQueuedUserMessage?: boolean;
  usedPreviewBrowser?: boolean;
}

const PREVIEW_BROWSER_TOOL_RE =
  /(?:^|[\s."'/:_-])(?:mcp_t3-code_|t3-code\.)?preview_(?:open|navigate|act|snapshot|status|resize|evaluate|dialog|recording_start|recording_stop|set_appearance|wait_for)\b/i;

export function hasPreviewBrowserActivity(
  readRes: T3ThreadReadResult,
  afterPosition = -1,
): boolean {
  const items = readRes.items ?? readRes.messages ?? [];
  for (const item of items) {
    if (typeof item.position === "number" && item.position <= afterPosition) continue;
    const kind = String(item.type ?? item.kind ?? "").toLowerCase();
    const fields = [
      typeof item.title === "string" ? item.title : "",
      typeof item.toolName === "string" ? item.toolName : "",
      typeof item.name === "string" ? item.name : "",
      typeof item.itemId === "string" ? item.itemId : "",
      // Dynamic/MCP tools store `{"toolName":"t3-code.preview_open",...}` in `item.text`
      (kind === "dynamic_tool" || kind === "tool_call" || kind === "mcp_tool_call") &&
      typeof item.text === "string"
        ? item.text.slice(0, 300)
        : "",
    ];
    if (fields.some((f) => f && PREVIEW_BROWSER_TOOL_RE.test(f))) {
      return true;
    }
  }
  return false;
}

const MAX_ACTIVE_TRACK_MS = 30 * 60 * 1000; // 30 minutes safety cap
const MAX_CATCH_UP_AGE_MS = 24 * 60 * 60 * 1000; // Older messages are likely out of date
const LONG_RUN_ICON_DELAY_MS = 20_000; // Preserve Discord's 2-renames-per-10m budget on short turns
const TITLE_WAIT_TIMEOUT_MS = 10_000;
const TITLE_WAIT_POLL_MS = 500;

function extractAssistantItems(readRes: T3ThreadReadResult): Array<{
  position: number;
  text: string;
  raw: T3ThreadMessageItem;
}> {
  const rawItems: T3ThreadMessageItem[] = readRes.items ?? readRes.messages ?? [];
  const results: Array<{ position: number; text: string; raw: T3ThreadMessageItem }> = [];

  for (const item of rawItems) {
    const role = String(item.role ?? item.kind ?? item.type ?? "").toLowerCase();
    const isAssistant =
      role === "assistant" ||
      role === "assistant_message" ||
      role === "agent" ||
      role === "model";
    if (!isAssistant) continue;

    const text =
      typeof item.text === "string"
        ? item.text
        : typeof item.content === "string"
          ? item.content
          : "";
    if (!text.trim()) continue;

    const pos = typeof item.position === "number" ? item.position : -1;
    results.push({ position: pos, text: text.trim(), raw: item });
  }
  return results;
}

const IN_PROGRESS_ITEM_STATUSES = new Set([
  "running",
  "in_progress",
  "starting",
  "streaming",
  "pending",
]);

/**
 * Extract completed assistant messages that belong to an earlier turn while a
 * newer (e.g. queued) turn is already running. This lets the bridge deliver
 * each turn's final reply immediately instead of holding it until all queued
 * turns finish and merging them into a single Discord message.
 */
export function extractPriorRunCompletedAssistantItems(
  readRes: T3ThreadReadResult,
  afterPosition: number,
): Array<{ position: number; text: string; raw: T3ThreadMessageItem }> {
  const activeRunId = readRes.thread?.activeRunId ?? undefined;
  const waitingOnlyOnSubagents = isWaitingOnlyOnSubagents(readRes);
  const rawItems: T3ThreadMessageItem[] = readRes.items ?? readRes.messages ?? [];

  let latestUserPos: number | undefined;
  for (const item of rawItems) {
    const kind = String(item.type ?? item.kind ?? item.role ?? "").toLowerCase();
    if (kind === "user" || kind === "user_message") {
      if (
        typeof item.position === "number" &&
        item.position > afterPosition &&
        (latestUserPos === undefined || item.position > latestUserPos)
      ) {
        latestUserPos = item.position;
      }
    }
  }

  return extractAssistantItems(readRes)
    .filter((i) => {
      if (i.position <= afterPosition) return false;
      const itemStatus = String(i.raw.status ?? "").toLowerCase();
      if (IN_PROGRESS_ITEM_STATUSES.has(itemStatus)) return false;

      if (waitingOnlyOnSubagents) {
        return true;
      }
      if (activeRunId && i.raw.runId) {
        return i.raw.runId !== activeRunId;
      }
      if (latestUserPos !== undefined && i.position < latestUserPos) {
        return true;
      }
      return false;
    })
    .sort((a, b) => a.position - b.position);
}

/**
 * Group assistant items by `runId` (preserving order) so replies from distinct
 * turns are never concatenated into one Discord message even if two turns
 * settle within a single poll tick.
 */
export function groupAssistantItemsByRun<T extends { raw: T3ThreadMessageItem }>(items: T[]): T[][] {
  const groups: T[][] = [];
  let currentRunId: string | undefined;

  for (const item of items) {
    const runId = item.raw.runId;
    if (groups.length === 0) {
      groups.push([item]);
      currentRunId = runId;
      continue;
    }
    if (runId && currentRunId && runId !== currentRunId) {
      groups.push([item]);
      currentRunId = runId;
    } else {
      groups[groups.length - 1]!.push(item);
      if (runId && !currentRunId) currentRunId = runId;
    }
  }
  return groups;
}

function parseToolName(item: T3ThreadMessageItem): string | undefined {
  if (typeof item.title === "string" && item.title.trim()) return item.title.trim();
  const raw = typeof item.text === "string" ? item.text : "";
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { toolName?: string; name?: string; command?: string };
    const name = parsed.toolName ?? parsed.name;
    if (name) return name.replace(/^mcp__t3-code__/, "");
    if (parsed.command) return `bash: ${parsed.command.slice(0, 40)}`;
  } catch {
    const m = raw.match(/"toolName"\s*:\s*"([^"]+)"/);
    if (m?.[1]) return m[1].replace(/^mcp__t3-code__/, "");
    const firstLine = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (firstLine?.startsWith("$ ")) {
      return firstLine.slice(2).trim().slice(0, 60);
    }
  }
  return undefined;
}

export interface TraceImage {
  mimeType: string;
  data: string;
}

export interface TraceItem {
  key: string;
  cacheKey: string;
  chunks: string[];
  renderStyle?: "container" | "plain";
  accentColor?: number;
  images?: TraceImage[];
  localImagePaths?: string[];
  htmlRenderSpec?: HtmlRenderSpec;
  completed?: boolean;
  /** Set when this trace item is an intermediate assistant commentary already posted in chronological order. */
  assistantItemKey?: string;
  assistantPosition?: number;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;
const DATA_URI_IMAGE_RE = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/i;

export function looksLikeTruncatedImageTrace(item: T3ThreadMessageItem): boolean {
  if (!item.textTruncated) return false;
  const kind = String(item.type ?? item.kind ?? item.role ?? "").toLowerCase();
  if (kind !== "dynamic_tool" && kind !== "tool_call" && kind !== "command_execution") {
    return false;
  }
  const raw =
    typeof item.text === "string"
      ? item.text
      : typeof item.content === "string"
        ? item.content
        : "";
  if (!raw) return false;
  return (
    /"type"\s*:\s*"image"/.test(raw) ||
    /"mimeType"\s*:\s*"image\//.test(raw) ||
    /"media_type"\s*:\s*"image\//.test(raw) ||
    /data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(raw)
  );
}

export function extractLocalImagePaths(raw: string, title?: string): string[] {
  const found = new Set<string>();
  const addCandidate = (candidate: unknown): void => {
    if (typeof candidate !== "string") return;
    const trimmed = candidate.trim();
    if (trimmed && IMAGE_EXT_RE.test(trimmed)) {
      found.add(trimmed);
    }
  };

  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { input?: Record<string, unknown> };
      const input = parsed?.input;
      if (input && typeof input === "object") {
        addCandidate(
          input.path ??
            input.Path ??
            input.filePath ??
            input.file_path ??
            input.target_file ??
            input.AbsolutePath,
        );
      }
    } catch {
      const m = trimmed.match(
        /"(?:path|Path|filePath|file_path|target_file|AbsolutePath)"\s*:\s*"((?:\\.|[^"\\])+)"/,
      );
      if (m?.[1]) {
        try {
          addCandidate(JSON.parse(`"${m[1]}"`) as string);
        } catch {
          addCandidate(m[1].replace(/\\\\/g, "\\"));
        }
      }
    }
  }

  if (found.size === 0 && title) {
    const titleMatch = title.trim().match(/^(?:Read|View)\s+((?:\/|[A-Za-z]:[\\/]).+)$/i);
    if (titleMatch?.[1]) {
      addCandidate(titleMatch[1]);
    }
  }

  return Array.from(found);
}

function imageExtFromMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  if (lower.includes("webp")) return "webp";
  if (lower.includes("gif")) return "gif";
  return "png";
}

function pushTraceImage(
  images: TraceImage[] | undefined,
  mimeType: string,
  rawData: string,
): string {
  let effectiveMime = mimeType;
  let cleaned = rawData.trim();
  const dataUriMatch = cleaned.match(DATA_URI_IMAGE_RE);
  if (dataUriMatch?.[1] && dataUriMatch[2]) {
    effectiveMime = dataUriMatch[1];
    cleaned = dataUriMatch[2];
  }
  cleaned = cleaned.replace(/\s+/g, "");
  if (images && images.length < 4 && cleaned.length > 0) {
    images.push({ mimeType: effectiveMime, data: cleaned });
  }
  return effectiveMime;
}

function sanitizeToolJsonValue(value: unknown, images?: TraceImage[]): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeToolJsonValue(item, images));
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (obj.type === "image" && typeof obj.data === "string") {
      const rawMime =
        typeof obj.mimeType === "string"
          ? obj.mimeType
          : typeof obj.mime_type === "string"
            ? obj.mime_type
            : typeof obj.mediaType === "string"
              ? obj.mediaType
              : typeof obj.media_type === "string"
                ? obj.media_type
                : "image/png";
      const mime = pushTraceImage(images, rawMime, obj.data);
      return `[image: ${mime}]`;
    }
    if (obj.type === "image" && obj.source && typeof obj.source === "object") {
      const src = obj.source as Record<string, unknown>;
      if (typeof src.data === "string") {
        const rawMime =
          typeof src.media_type === "string"
            ? src.media_type
            : typeof src.mimeType === "string"
              ? src.mimeType
              : "image/png";
        const mime = pushTraceImage(images, rawMime, src.data);
        return `[image: ${mime}]`;
      }
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === "data" && typeof v === "string" && v.length > 100) {
        const dataUriMatch = v.trim().match(DATA_URI_IMAGE_RE);
        if (dataUriMatch?.[1] && dataUriMatch[2]) {
          const mime = pushTraceImage(images, dataUriMatch[1], dataUriMatch[2]);
          out[k] = `[image: ${mime}]`;
        } else {
          out[k] = `[omitted ${v.length} chars]`;
        }
      } else {
        out[k] = sanitizeToolJsonValue(v, images);
      }
    }
    return out;
  }
  if (typeof value === "string") {
    const dataUriMatch = value.trim().match(DATA_URI_IMAGE_RE);
    if (dataUriMatch?.[1] && dataUriMatch[2]) {
      const mime = pushTraceImage(images, dataUriMatch[1], dataUriMatch[2]);
      return `[image: ${mime}]`;
    }
    if (value.length > 500) {
      return `${value.slice(0, 500)}…`;
    }
  }
  return value;
}

function redactUnparsedBase64(text: string): string {
  return text
    .replace(/"data"\s*:\s*"[^"]{50,}(?:"|$)/g, '"data":"[omitted base64]"')
    .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{50,}/gi, "[omitted base64 image]");
}

export function formatToolTraceDetail(
  raw: string,
  toolName?: string,
): { detail?: string; images: TraceImage[] } {
  const trimmed = raw.trim();
  const images: TraceImage[] = [];
  if (!trimmed || trimmed === toolName) return { images };

  let formatted = trimmed;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const sanitized = sanitizeToolJsonValue(parsed, images);
      formatted = JSON.stringify(sanitized, null, 2);
    } catch {
      formatted = redactUnparsedBase64(trimmed);
    }
  } else {
    formatted = redactUnparsedBase64(trimmed);
  }

  if (formatted.length > 800) {
    formatted = `${formatted.slice(0, 800)}…`;
  }
  return { detail: formatted, images };
}

function shortenDisplayPath(rawPath: string): string {
  const normalized = rawPath.trim().replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 2) return normalized;
  const file = parts[parts.length - 1]!;
  const parent = parts[parts.length - 2]!;
  if (parent.length > 28 || /^(?:tmp|t3-)|[0-9a-f]{8,}$/i.test(parent)) {
    return file;
  }
  return `${parent}/${file}`;
}

function shortenPathsInLabel(label: string): string {
  return label.replace(
    /(?:\/?[A-Za-z]:[\\/][^\s"'`]+|\/(?:home|Users|tmp|var|opt|etc|srv|root|mnt)\/[^\s"'`]+)/g,
    (match) => shortenDisplayPath(match),
  );
}

function parseToolJsonSafe(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function extractLineRangeSuffix(parsed?: Record<string, unknown>): string {
  const input = parsed?.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  const inp = input as Record<string, unknown>;
  const start = inp.StartLine ?? inp.startLine ?? inp.start_line ?? inp.offset;
  const end = inp.EndLine ?? inp.endLine ?? inp.end_line;
  const limit = inp.limit;
  if (typeof start === "number" && typeof end === "number") {
    return ` *(L${start}–${end})*`;
  }
  if (typeof start === "number" && typeof limit === "number") {
    return ` *(L${start}–${start + limit - 1})*`;
  }
  if (typeof start === "number") {
    return ` *(L${start}+)*`;
  }
  return "";
}

function extractFileChangePaths(text: string): string[] {
  const rawLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const pathLines: string[] = [];
  for (const line of rawLines) {
    // Stop immediately when unified diff content begins
    if (/^(?:diff --git\b|---\s|\+\+\+\s|@@\s)/.test(line)) break;
    if (/^[-*•]\s/.test(line)) continue;
    if (
      /(?:no edits were applied|target content not found|failed to|error:|exception:)/i.test(
        line,
      )
    ) {
      continue;
    }
    if (/^(?:\/|~\/|\/?[A-Za-z]:[\\/])/.test(line)) {
      pathLines.push(line);
      continue;
    }
    if (
      !/[;:]/.test(line) &&
      !/\s+\S+\s+/.test(line) &&
      (line.includes("/") || /\.[A-Za-z0-9]{1,10}$/.test(line))
    ) {
      pathLines.push(line);
    }
  }
  if (pathLines.length > 0) return pathLines;
  return rawLines.length > 0 ? [rawLines[0]!] : [];
}

export function formatCompactToolLine(params: {
  kind: "command_execution" | "tool" | "file_change" | "search";
  toolName?: string;
  title?: string;
  commandInput?: string;
  text: string;
  failed?: boolean;
}): string {
  const parsed = parseToolJsonSafe(params.text);
  const rawTitle = params.title?.trim() || "";
  const isReadTool =
    params.kind === "tool" &&
    (/^read\b/i.test(rawTitle) ||
      /^read(?:_file)?$/i.test(params.toolName ?? "") ||
      (typeof parsed?.toolName === "string" && /^read(?:_file)?$/i.test(parsed.toolName)));
  const isHtmlPreview =
    params.kind === "tool" &&
    (isHtmlPreviewToolName(params.toolName) ||
      (typeof parsed?.toolName === "string" && isHtmlPreviewToolName(parsed.toolName)));
  const icon =
    params.kind === "command_execution"
      ? "💻"
      : params.kind === "file_change"
        ? "📝"
        : params.kind === "search"
          ? "🔍"
          : isReadTool
            ? "📖"
            : isHtmlPreview
              ? "🎨"
              : "🔧";

  const isGenericCommandTitle =
    params.kind === "command_execution" &&
    /^(?:ran|run|running|execute|executed)?\s*(?:shell|bash|terminal)?\s*command$|^shell$|^bash$/i.test(
      rawTitle,
    );
  const isGenericFileChangeTitle =
    params.kind === "file_change" &&
    /^(?:changed|edited|modified|updated|written)\s+files?$/i.test(rawTitle);
  let label = isGenericCommandTitle || isGenericFileChangeTitle ? "" : rawTitle;
  if (!label && params.kind === "search" && parsed) {
    const pattern =
      (typeof parsed.pattern === "string" && parsed.pattern.trim()) ||
      (typeof parsed.query === "string" && parsed.query.trim()) ||
      "";
    if (pattern) {
      label = `Searched ${pattern}`;
    }
  }
  if (!label && params.kind === "file_change" && params.text.trim()) {
    const fileLines = extractFileChangePaths(params.text);
    if (fileLines.length > 0) {
      label = fileLines.map((f) => shortenPathsInLabel(f)).join(", ");
    }
  }
  if (!label && params.kind === "command_execution" && params.commandInput?.trim()) {
    label = params.commandInput.trim();
  }
  if (!label && parsed) {
    const inp =
      parsed.input && typeof parsed.input === "object" && !Array.isArray(parsed.input)
        ? (parsed.input as Record<string, unknown>)
        : undefined;
    const cmd =
      typeof parsed.command === "string"
        ? parsed.command
        : typeof inp?.CommandLine === "string"
          ? inp.CommandLine
          : typeof inp?.command === "string"
            ? inp.command
            : undefined;
    if (params.kind === "command_execution" && cmd) {
      label = cmd;
    } else {
      const name =
        (typeof parsed.toolName === "string" && parsed.toolName) ||
        (typeof parsed.name === "string" && parsed.name) ||
        params.toolName ||
        "tool";
      const cleanName = name.replace(/^mcp__t3-code__/, "");
      const target =
        (typeof inp?.path === "string" && inp.path) ||
        (typeof inp?.Path === "string" && inp.Path) ||
        (typeof inp?.filePath === "string" && inp.filePath) ||
        (typeof inp?.file_path === "string" && inp.file_path) ||
        (typeof inp?.query === "string" && inp.query) ||
        (typeof inp?.pattern === "string" && inp.pattern) ||
        (typeof inp?.url === "string" && inp.url) ||
        "";
      label = target ? `${cleanName} ${target}` : cleanName;
    }
  }
  if (!label && params.kind === "command_execution" && params.text.trim()) {
    const firstLine = params.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (firstLine) {
      label = firstLine.replace(/^\$\s+/, "").trim();
    }
  }
  if (!label) {
    label = params.toolName?.trim() || (params.kind === "command_execution" ? "command" : "tool");
  }

  label = shortenPathsInLabel(label).replace(/\s+/g, " ").trim();
  if (label.length > 100) {
    label = `${label.slice(0, 99)}…`;
  }
  const safeLabel = label.replace(/`/g, "'");
  const lineRange = params.kind === "tool" ? extractLineRangeSuffix(parsed) : "";
  const failMark = params.failed ? " ❌" : "";
  return `${icon} \`${safeLabel}\`${lineRange}${failMark}`;
}

function collapseConsecutiveDuplicateLines(lines: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    let count = 1;
    while (i + count < lines.length && lines[i + count] === line) {
      count++;
    }
    out.push(count > 1 ? `${line} ×${count}` : line);
    i += count;
  }
  return out;
}

function chunkToolGroupLines(lines: string[], maxLen = 3500): string[] {
  const collapsed = collapseConsecutiveDuplicateLines(lines);
  const chunks: string[] = [];
  let current = "";
  for (const line of collapsed) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > maxLen && current) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function stripT3McpUserWrapper(text: string): string {
  return text
    .replace(/^\[T3 Code: this message came through T3 Code's tools[^\]]*\]\s*/i, "")
    .trim();
}

export function formatQueuedConfirmationMessage(promptText: string, maxLen = 1400): string {
  const trimmed = promptText.trim();
  const clipped = trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
  const quoted = clipped
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `📥 **Queued for next turn:**\n${quoted}`;
}

/**
 * Formats an incoming T3 Code `user_message` item for mirroring into Discord.
 * Returns `undefined` for messages originated by `t3-discode` itself over MCP,
 * while surfacing both T3 Code UI messages (`creationSource !== "mcp"`) and
 * thread-to-thread agent messages (`senderThreadId` / `createdBy === "agent"`).
 */
export function formatExternalUserMessageForDiscord(
  item: Pick<T3ThreadMessageItem, "creationSource" | "createdBy" | "senderThreadId">,
  fullText: string,
  resolveDiscordThreadId?: (t3ThreadId: string) => string | undefined,
): string | undefined {
  const trimmed = fullText.trim();
  if (!trimmed) return undefined;

  const senderThreadId =
    typeof item.senderThreadId === "string" && item.senderThreadId.trim()
      ? item.senderThreadId.trim()
      : undefined;
  const createdBy = String(item.createdBy ?? "").toLowerCase();
  const isAgentThreadMessage = Boolean(senderThreadId) || createdBy === "agent";

  if (isAgentThreadMessage) {
    const cleaned = stripT3McpUserWrapper(trimmed);
    if (!cleaned) return undefined;
    const senderDiscordId = senderThreadId ? resolveDiscordThreadId?.(senderThreadId) : undefined;
    const header = senderDiscordId
      ? `🔗 **Message from <#${senderDiscordId}>:**`
      : "🔗 **Message from another T3 Code thread:**";
    return `${header}\n\n${cleaned}`;
  }

  const source = String(item.creationSource ?? "").toLowerCase();
  const fromMcp =
    source === "mcp" ||
    trimmed.startsWith("[T3 Code: this message came through T3 Code's tools");
  if (fromMcp) return undefined;

  return `💬 **You (from T3 Code):**\n> ${trimmed}`;
}

export const LONG_REPORT_THRESHOLD_CHARS = 6000;

/**
 * When a single assistant reply exceeds `maxInlineChars`, turns it into a clean
 * preview plus an attached `.md` file so long audits/reports don't flood Discord.
 */
export function buildLongReportAttachment(
  text: string,
  maxInlineChars = LONG_REPORT_THRESHOLD_CHARS,
  previewChars = 1400,
): { preview: string; fileName: string; buffer: Buffer } | undefined {
  const trimmed = text.trim();
  if (trimmed.length <= maxInlineChars) return undefined;

  const headingMatch = /^#{1,3}\s+(.+)$/m.exec(trimmed);
  const rawSlug = (headingMatch?.[1] ?? "report")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const fileName = `${rawSlug || "report"}.md`;

  let cut = trimmed.slice(0, previewChars);
  const paraBreak = cut.lastIndexOf("\n\n");
  if (paraBreak >= previewChars * 0.5) {
    cut = cut.slice(0, paraBreak);
  } else {
    const lineBreak = cut.lastIndexOf("\n");
    if (lineBreak >= previewChars * 0.6) {
      cut = cut.slice(0, lineBreak);
    }
  }
  // Close an unclosed fenced code block if we sliced inside one
  const fenceCount = (cut.match(/^```/gm) ?? []).length;
  const closingFence = fenceCount % 2 === 1 ? "\n```" : "";

  const preview = `${cut.trimEnd()}${closingFence}\n\n-# 📄 Full report attached as \`${fileName}\` (${trimmed.length.toLocaleString()} chars)`;
  return {
    preview,
    fileName,
    buffer: Buffer.from(trimmed, "utf8"),
  };
}

export function formatQueuedTurnStartBanner(promptText: string, maxLen = 800): string {
  const trimmed = stripT3McpUserWrapper(promptText);
  const clipped = trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
  const quoted = clipped
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `▶️ **Now working on queued message:**\n${quoted}`;
}

export function extractTraceItems(
  readRes: T3ThreadReadResult,
  afterPosition: number,
  maxPosition?: number,
  opts?: { includeUserMessages?: boolean; allowLocalImages?: boolean },
): TraceItem[] {
  const allowLocalImages = opts?.allowLocalImages !== false;
  const items = (readRes.items ?? readRes.messages ?? [])
    .filter((i) => {
      if (typeof i.position !== "number") return true;
      if (i.position <= afterPosition) return false;
      if (maxPosition !== undefined && i.position > maxPosition) return false;
      return true;
    })
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

  const results: TraceItem[] = [];
  let pendingGroup: { firstKey: string; lines: string[]; allCompleted: boolean } | null = null;
  let pendingSubagents: {
    firstKey: string;
    lines: string[];
    anyRunning: boolean;
  } | null = null;

  const flushSubagents = (closedByFollowingItem: boolean): void => {
    if (!pendingSubagents || pendingSubagents.lines.length === 0) {
      pendingSubagents = null;
      return;
    }
    const content = pendingSubagents.lines.join("\n");
    results.push({
      key: `subagent-group:${pendingSubagents.firstKey}`,
      cacheKey: `subagent-group:${pendingSubagents.anyRunning ? "running" : "done"}:\n${content}`,
      chunks: [content],
      renderStyle: "container",
      accentColor: pendingSubagents.anyRunning
        ? DELEGATING_CONTAINER_ACCENT
        : TRACE_CONTAINER_ACCENT,
      completed: closedByFollowingItem && !pendingSubagents.anyRunning,
    });
    pendingSubagents = null;
  };

  const flushGroup = (closedByFollowingItem: boolean): void => {
    if (!pendingGroup || pendingGroup.lines.length === 0) {
      pendingGroup = null;
      return;
    }
    const chunks = chunkToolGroupLines(pendingGroup.lines);
    results.push({
      key: `tool-group:${pendingGroup.firstKey}`,
      cacheKey: `tool-group:\n${pendingGroup.lines.join("\n")}`,
      chunks,
      renderStyle: "container",
      // Only finalize once a subsequent thinking/media item closes the burst
      completed: closedByFollowingItem && pendingGroup.allCompleted,
    });
    pendingGroup = null;
  };

  const flushOpenGroups = (closedByFollowingItem: boolean): void => {
    flushGroup(closedByFollowingItem);
    flushSubagents(closedByFollowingItem);
  };

  const isNonAssistantWorkKind = (k: string): boolean =>
    k === "reasoning" ||
    k === "thinking" ||
    k === "todo_list" ||
    k === "subagent" ||
    k === "command_execution" ||
    k === "file_change" ||
    k === "file_search" ||
    k === "web_search" ||
    k === "dynamic_tool" ||
    k === "tool_call" ||
    k === "mcp_tool_call" ||
    k === "notification";

  const isAssistantKind = (k: string): boolean =>
    k === "assistant" || k === "assistant_message" || k === "agent" || k === "model";

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx]!;
    const kind = String(item.type ?? item.kind ?? item.role ?? "").toLowerCase();
    const status = String(item.status ?? "").toLowerCase();
    const completed = status === "completed" || status === "failed";
    const text =
      typeof item.text === "string"
        ? item.text.trim()
        : typeof item.content === "string"
          ? item.content.trim()
          : "";
    const key = item.itemId ?? item.id ?? `pos:${item.position ?? results.length}`;

    if (opts?.includeUserMessages && (kind === "user" || kind === "user_message")) {
      const cleaned = stripT3McpUserWrapper(text);
      if (!cleaned) continue;
      flushOpenGroups(true);
      results.push({
        key: `queued-user:${key}`,
        cacheKey: `queued-user:${cleaned}`,
        chunks: [formatQueuedTurnStartBanner(cleaned)],
        renderStyle: "plain",
        completed: true,
      });
    } else if (kind === "notification") {
      if (!text) continue;
      flushOpenGroups(true);
      results.push({
        key: `notif:${key}`,
        cacheKey: `notif:${text}`,
        chunks: [`-# ⚡ ${text.replace(/\s+/g, " ").trim()}`],
        renderStyle: "plain",
        completed: true,
      });
    } else if (kind === "todo_list") {
      const formattedTodo = formatTodoListTrace(text);
      if (!formattedTodo) continue;
      flushOpenGroups(true);
      const todoKey =
        typeof item.runId === "string" && item.runId
          ? `todo-list:${item.runId}`
          : `todo-list:${key}`;
      const existingTodo = results.find((r) => r.key === todoKey);
      if (existingTodo) {
        existingTodo.cacheKey = `todo:${formattedTodo}`;
        existingTodo.chunks = [formattedTodo];
      } else {
        results.push({
          key: todoKey,
          cacheKey: `todo:${formattedTodo}`,
          chunks: [formattedTodo],
          renderStyle: "container",
          // Keep editable throughout the turn; thinkingTextCache avoids redundant edits
          completed: false,
        });
      }
    } else if (kind === "subagent") {
      flushGroup(true);
      const roleTitle = (typeof item.title === "string" && item.title.trim()) || "Subagent";
      const safeRole = roleTitle.replace(/\*/g, "\\*");
      const isRunning = status === "running" || status === "in_progress" || status === "queued";
      const isFailed = status === "failed" || status === "error";
      const line = isRunning
        ? `🤖 **${safeRole}** · *running…*`
        : isFailed
          ? `🤖 **${safeRole}** ❌`
          : `✅ **${safeRole}** · *done*`;
      if (!pendingSubagents) {
        pendingSubagents = { firstKey: key, lines: [line], anyRunning: isRunning };
      } else {
        pendingSubagents.lines.push(line);
        pendingSubagents.anyRunning = pendingSubagents.anyRunning || isRunning;
      }
    } else if (kind === "reasoning" || kind === "thinking") {
      if (!text) continue;
      const chunks = chunkMutedThinkingTrace(text);
      if (chunks.length === 0) continue;
      flushOpenGroups(true);
      results.push({
        key,
        cacheKey: `thinking:${text}`,
        chunks,
        renderStyle: "container",
        completed,
      });
    } else if (isAssistantKind(kind)) {
      // Intermediate assistant commentary (e.g. OpenCode/Claude narrating between tool calls):
      // Only emit inline when followed by non-assistant work (tools, thinking, notifications)
      // or a later run's assistant message, so consecutive assistant blocks in the same run
      // stay grouped with proper paragraph spacing at settle.
      const currentRunId = typeof item.runId === "string" ? item.runId : undefined;
      const hasSubsequentWork = items.slice(idx + 1).some((later) => {
        const laterKind = String(later.type ?? later.kind ?? later.role ?? "").toLowerCase();
        if (isNonAssistantWorkKind(laterKind)) return true;
        if (isAssistantKind(laterKind)) {
          const laterRunId = typeof later.runId === "string" ? later.runId : undefined;
          return Boolean(currentRunId && laterRunId && laterRunId !== currentRunId);
        }
        return false;
      });
      if (hasSubsequentWork) {
        flushOpenGroups(true);
        if (completed && text) {
          const chunks = chunkMarkdownForDiscord(formatLinksForDiscord(text));
          if (chunks.length > 0) {
            results.push({
              key,
              cacheKey: `commentary:${text}`,
              chunks,
              renderStyle: "plain",
              completed: true,
              assistantItemKey: key,
              assistantPosition: typeof item.position === "number" ? item.position : undefined,
            });
          }
        }
      }
    } else if (
      kind === "command_execution" ||
      kind === "file_change" ||
      kind === "file_search" ||
      kind === "web_search" ||
      kind === "dynamic_tool" ||
      kind === "tool_call" ||
      kind === "mcp_tool_call"
    ) {
      flushSubagents(true);
      const sentToUser = extractSentToUser(item);
      if (sentToUser?.text) {
        flushGroup(true);
        results.push({
          key,
          cacheKey: `sent-to-user:${sentToUser.text}`,
          chunks: chunkMarkdownForDiscord(formatLinksForDiscord(sentToUser.text)),
          renderStyle: "plain",
          completed: true,
        });
        continue;
      }
      const isCommand = kind === "command_execution";
      const isFileChange = kind === "file_change";
      const isSearch = kind === "file_search" || kind === "web_search";
      const toolName =
        parseToolName(item) ?? (isCommand || isFileChange || isSearch ? undefined : "tool");
      const title = typeof item.title === "string" ? item.title : undefined;
      const commandInput =
        typeof item.commandInput === "string" ? item.commandInput : undefined;

      // Dedicated full-width visual artifact rendering for `html_render`
      if (!isCommand && !isFileChange && !isSearch && isHtmlRenderToolName(toolName)) {
        flushGroup(true);
        const spec = extractHtmlRenderSpec(text, title) ?? {
          title: title?.trim() || "HTML Artifact",
          height: 560,
        };
        const safeTitle = spec.title.replace(/\*/g, "\\*");
        const caption =
          status === "failed"
            ? `📊 **${safeTitle}** ❌`
            : completed
              ? `📊 **${safeTitle}**`
              : `📊 **Rendering ${safeTitle}…**`;
        results.push({
          key,
          cacheKey: `html-render:${status}:${spec.title}:${spec.attachmentId ?? ""}:${spec.filePath ?? ""}:${spec.html?.length ?? 0}`,
          chunks: [caption],
          renderStyle: "plain",
          htmlRenderSpec: status === "failed" ? undefined : spec,
          completed,
        });
        continue;
      }

      const { images } =
        isFileChange || isSearch ? { images: [] } : formatToolTraceDetail(text, toolName);
      const localImagePaths =
        allowLocalImages && !isCommand && !isFileChange && !isSearch && images.length === 0
          ? extractLocalImagePaths(text, title)
          : undefined;
      const line = formatCompactToolLine({
        kind: isCommand
          ? "command_execution"
          : isFileChange
            ? "file_change"
            : isSearch
              ? "search"
              : "tool",
        toolName,
        title,
        commandInput,
        text,
        failed: status === "failed",
      });
      const hasMedia =
        !isFileChange &&
        !isSearch &&
        (images.length > 0 ||
          (localImagePaths !== undefined && localImagePaths.length > 0) ||
          looksLikeTruncatedImageTrace(item));

      if (hasMedia) {
        flushGroup(true);
        const imgSig =
          images.length > 0
            ? `\nimg:${images.length}`
            : localImagePaths?.length
              ? `\nlocal:${localImagePaths.join(",")}`
              : "";
        results.push({
          key,
          cacheKey: `media-tool:${line}${imgSig}`,
          chunks: [line],
          renderStyle: "container",
          images,
          localImagePaths,
          completed,
        });
      } else {
        if (!pendingGroup) {
          pendingGroup = { firstKey: key, lines: [line], allCompleted: completed };
        } else {
          pendingGroup.lines.push(line);
          pendingGroup.allCompleted = pendingGroup.allCompleted && completed;
        }
      }
    } else if (kind !== "secret_request") {
      // The read cursor moves past these, so a group must not continue across them either.
      flushOpenGroups(true);
    }
  }
  flushOpenGroups(false);
  return results;
}

async function readThreadPagesAfter(
  t3: T3McpClient,
  params: {
    threadId: string;
    view?: "messages" | "activity";
    afterPosition: number;
    limit?: number;
    maxCharsPerItem?: number;
    environmentId?: string;
  },
): Promise<T3ThreadReadResult> {
  if (typeof t3.readThreadAllAfter === "function") {
    return t3.readThreadAllAfter(params);
  }
  return t3.readThread(params);
}

/**
 * Computes the highest item position we can safely advance `activityCursor` to
 * during an active turn without re-fetching old pages, splitting an open tool
 * group, or skipping any in-progress / undelivered assistant item.
 */
export function computeSafeActivityCursor(
  readRes: T3ThreadReadResult,
  currentCursor: number,
  state: {
    deliveredAssistantKeys: Set<string>;
    deliveredAssistantPositions: Set<number>;
    announceQueuedUserMessage?: boolean;
  },
): number {
  const items = (readRes.items ?? readRes.messages ?? [])
    .filter((i): i is T3ThreadMessageItem & { position: number } =>
      typeof i.position === "number" && i.position > currentCursor,
    )
    .sort((a, b) => a.position - b.position);

  let safePos = currentCursor;
  for (const item of items) {
    const kind = String(item.type ?? item.kind ?? item.role ?? "").toLowerCase();
    const status = String(item.status ?? "").toLowerCase();
    // An answered or closed secret request may read as cancelled; only an open one holds the cursor.
    if (kind === "secret_request" && status !== "waiting") continue;
    const completed =
      status === "completed" ||
      status === "failed" ||
      status === "" ||
      (kind === "subagent" && status === "idle");

    if (!completed) {
      break;
    }

    if (kind === "subagent") {
      // Do not advance into an unclosed subagent group while adjacent subagents may still be running
      continue;
    }

    if (kind === "todo_list") {
      const todoText =
        typeof item.text === "string"
          ? item.text
          : typeof item.content === "string"
            ? item.content
            : "";
      const steps = parseTodoListSteps(todoText);
      const hasOpenSteps = steps.some((s) => s.status === "running" || s.status === "pending");
      if (hasOpenSteps) {
        // Keep re-reading the active checklist so step updates edit the Discord Tasks message live
        break;
      }
      safePos = item.position;
      continue;
    }

    if (
      kind === "command_execution" ||
      kind === "file_change" ||
      kind === "file_search" ||
      kind === "web_search" ||
      kind === "dynamic_tool" ||
      kind === "tool_call" ||
      kind === "mcp_tool_call"
    ) {
      // Do not advance into an unclosed tool burst — wait for a subsequent closing item
      // so consecutive tool calls keep the same group key and edit cleanly in place.
      continue;
    }

    if (
      kind === "assistant" ||
      kind === "assistant_message" ||
      kind === "agent" ||
      kind === "model"
    ) {
      const key = item.itemId ?? item.id;
      const delivered =
        (key !== undefined && state.deliveredAssistantKeys.has(key)) ||
        state.deliveredAssistantPositions.has(item.position);
      if (!delivered) {
        break;
      }
      safePos = item.position;
      continue;
    }

    if (kind === "user" || kind === "user_message") {
      if (state.announceQueuedUserMessage) {
        break;
      }
      safePos = item.position;
      continue;
    }

    // Completed reasoning / thinking / checkpoint closes any preceding tool burst.
    safePos = item.position;
  }

  return safePos;
}

function buildBottomStatusPreview(
  readRes: T3ThreadReadResult,
  afterPosition: number,
): string | undefined {
  const items = (readRes.items ?? readRes.messages ?? [])
    .filter((i) => typeof i.position !== "number" || i.position > afterPosition)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  if (items.length === 0) return undefined;

  let latestTool: string | undefined;
  let latestTodo: string | undefined;
  let latestAssistant: string | undefined;
  const runningSubagents: string[] = [];
  let lastKind: "thinking" | "tool" | "todo" | "subagent" | "assistant" | undefined;

  for (const item of items) {
    const kind = String(item.type ?? item.kind ?? item.role ?? "").toLowerCase();
    const status = String(item.status ?? "").toLowerCase();
    const text =
      typeof item.text === "string"
        ? item.text.trim()
        : typeof item.content === "string"
          ? item.content.trim()
          : "";

    if (kind === "reasoning" || kind === "thinking") {
      if (text) lastKind = "thinking";
    } else if (kind === "subagent") {
      if (status === "running" || status === "in_progress" || status === "queued") {
        const title = (typeof item.title === "string" && item.title.trim()) || "Subagent";
        runningSubagents.push(title);
        lastKind = "subagent";
      }
    } else if (kind === "todo_list") {
      const activeStep = parseTodoListSteps(text).find((s) => s.status === "running");
      if (activeStep) {
        latestTodo = activeStep.title;
        lastKind = "todo";
      }
    } else if (
      kind === "dynamic_tool" ||
      kind === "tool_call" ||
      kind === "mcp_tool_call" ||
      kind === "command_execution" ||
      kind === "file_change" ||
      kind === "file_search" ||
      kind === "web_search"
    ) {
      if (kind === "file_change") {
        latestTool = "editing file";
      } else if (kind === "file_search" || kind === "web_search") {
        latestTool = "searching";
      } else if (kind === "command_execution") {
        const rawCmd =
          (typeof item.commandInput === "string" && item.commandInput.trim()) ||
          text
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find(Boolean)
            ?.replace(/^\$\s+/, "")
            .trim() ||
          "";
        const compactCmd = rawCmd.replace(/\s+/g, " ").trim();
        latestTool = compactCmd
          ? compactCmd.length > 48
            ? `${compactCmd.slice(0, 47)}…`
            : compactCmd
          : "shell";
      } else {
        const parsedName = parseToolName(item);
        latestTool =
          isHtmlRenderToolName(parsedName) || isHtmlPreviewToolName(parsedName)
            ? "rendering visual"
            : parsedName ?? "tool";
      }
      lastKind = "tool";
    } else if (
      kind === "assistant" ||
      kind === "assistant_message" ||
      kind === "agent" ||
      kind === "model"
    ) {
      if (text) {
        latestAssistant = text;
        lastKind = "assistant";
      }
    }
  }

  if (lastKind === "assistant" && latestAssistant) {
    const formatted = formatLinksForDiscord(latestAssistant);
    const preview = formatted.length > 800 ? `…${formatted.slice(-800)}` : formatted;
    return `✍️ **Writing…**\n\n${preview}`;
  }

  if (lastKind === "tool" && latestTool) {
    const safeTool = latestTool.replace(/`/g, "'");
    return `🔧 **Working…** (\`${safeTool}\`)`;
  }

  if (lastKind === "subagent" && runningSubagents.length > 0) {
    return runningSubagents.length === 1
      ? `🤖 **Subagent working…** (\`${runningSubagents[0]}\`)`
      : `🤖 **${runningSubagents.length} subagents working…** (${runningSubagents.slice(0, 3).map((s) => `\`${s}\``).join(", ")})`;
  }

  if (lastKind === "todo" && latestTodo) {
    const clipped = latestTodo.length > 80 ? `${latestTodo.slice(0, 79)}…` : latestTodo;
    return `📋 **Working…** (\`${clipped}\`)`;
  }

  if (runningSubagents.length > 0) {
    return runningSubagents.length === 1
      ? `🤖 **Subagent working…** (\`${runningSubagents[0]}\`)`
      : `🤖 **${runningSubagents.length} subagents working…**`;
  }

  if (lastKind === "thinking") {
    return "🟡 **Working…**";
  }

  return undefined;
}

function highestPosition(readRes: T3ThreadReadResult, fallback: number): number {
  let max = fallback;
  if (typeof readRes.nextPosition === "number" && readRes.nextPosition > max) {
    max = readRes.nextPosition;
  }
  const items = readRes.items ?? readRes.messages ?? [];
  for (const item of items) {
    if (typeof item.position === "number" && item.position > max) {
      max = item.position;
    }
  }
  return max;
}

function isSettledStatus(status?: string): boolean {
  const s = (status ?? "").toLowerCase();
  return (
    s === "completed" ||
    s === "idle" ||
    s === "failed" ||
    s === "interrupted" ||
    s === "cancelled" ||
    s === "rolled_back"
  );
}

export function extractInitialUserMessage(
  readRes: T3ThreadReadResult,
): T3ThreadMessageItem | undefined {
  const rawItems = readRes.items ?? readRes.messages ?? [];
  let earliest: T3ThreadMessageItem | undefined;
  let earliestPos = Number.POSITIVE_INFINITY;
  for (const item of rawItems) {
    const role = String(item.role ?? item.kind ?? item.type ?? "").toLowerCase();
    if (role !== "user" && role !== "user_message") continue;
    const pos = typeof item.position === "number" ? item.position : Number.POSITIVE_INFINITY;
    if (!earliest || pos < earliestPos) {
      earliest = item;
      earliestPos = pos;
    }
  }
  return earliest;
}

export function getPendingSubagents(readRes: T3ThreadReadResult): T3PendingBackgroundTask[] {
  const tasks = readRes.thread?.pendingBackgroundTasks ?? [];
  return tasks.filter(
    (t): t is T3PendingBackgroundTask =>
      Boolean(t && (t.childThreadId || t.description || t.taskId)),
  );
}

export function hasPendingInput(readRes: T3ThreadReadResult, status?: string): boolean {
  if ((readRes.thread?.pendingRequestCount ?? 0) > 0) return true;
  if ((readRes.thread?.pendingQuestionRequestIds?.length ?? 0) > 0) return true;
  if ((status ?? "").toLowerCase() === "waiting") {
    // When a thread is waiting on background subagents/tasks and has no pending user
    // requests, it is NOT waiting for approval or user input.
    if (getPendingSubagents(readRes).length > 0) return false;
    return true;
  }
  return false;
}

/**
 * True when the main thread's own turn has finished (no activeRunId and latestRun
 * is not in progress), there are no pending approval/question requests, and the
 * thread is only in `waiting` because one or more background subagents are still
 * running. Completed assistant replies must still be delivered to Discord instead
 * of being held until every background subagent finishes.
 */
export function isWaitingOnlyOnSubagents(readRes: T3ThreadReadResult): boolean {
  const status = (readRes.thread?.status ?? readRes.status ?? "").toLowerCase();
  if (status !== "waiting") return false;
  if (getPendingSubagents(readRes).length === 0) return false;
  if (hasPendingInput(readRes, status)) return false;
  if (readRes.thread?.activeRunId) return false;
  const latestRun = latestThreadRun(readRes);
  if (latestRun && IN_PROGRESS_ITEM_STATUSES.has(String(latestRun.status ?? "").toLowerCase())) {
    return false;
  }
  return true;
}

export function summarizeSubagentActivity(readRes: T3ThreadReadResult): string {
  const meta = readThreadMeta(readRes);
  const latestRun = latestThreadRun(readRes);
  const status = (meta.status ?? latestRun?.status ?? "").toLowerCase();

  if (hasPendingInput(readRes, status)) {
    return "🔐 Waiting for approval/input";
  }
  if (status === "failed" || status === "interrupted" || status === "cancelled") {
    return `❌ ${status}`;
  }
  if (isSettledStatus(status)) {
    return "✅ Finished";
  }

  const items = [...(readRes.items ?? readRes.messages ?? [])].sort(
    (a, b) => (a.position ?? 0) - (b.position ?? 0),
  );
  let latestTool: string | undefined;
  let lastKind: "thinking" | "tool" | "assistant" | undefined;
  for (const item of items) {
    const kind = String(item.type ?? item.kind ?? item.role ?? "").toLowerCase();
    const text =
      typeof item.text === "string"
        ? item.text.trim()
        : typeof item.content === "string"
          ? item.content.trim()
          : "";
    if (kind === "reasoning" || kind === "thinking") {
      if (text) lastKind = "thinking";
    } else if (
      kind === "dynamic_tool" ||
      kind === "tool_call" ||
      kind === "mcp_tool_call" ||
      kind === "command_execution" ||
      kind === "file_change" ||
      kind === "file_search" ||
      kind === "web_search"
    ) {
      latestTool =
        kind === "file_change"
          ? "editing file"
          : kind === "file_search" || kind === "web_search"
            ? "searching"
            : parseToolName(item) ?? (kind === "command_execution" ? "shell" : "tool");
      lastKind = "tool";
    } else if (
      kind === "assistant" ||
      kind === "assistant_message" ||
      kind === "agent" ||
      kind === "model"
    ) {
      if (text) lastKind = "assistant";
    }
  }

  if (lastKind === "tool" && latestTool) {
    return `🔧 \`${latestTool}\``;
  }
  if (lastKind === "assistant") {
    return "✍️ Writing reply…";
  }
  if (lastKind === "thinking") {
    return "💭 Thinking…";
  }
  return "🟡 Working…";
}

function readThreadMeta(readRes: T3ThreadReadResult): {
  title?: string;
  status?: string;
  link?: string;
  providerInstanceId?: string;
  model?: string;
} {
  return {
    title: readRes.thread?.title ?? readRes.title,
    status: readRes.thread?.status ?? readRes.status,
    link: readRes.thread?.link ?? readRes.link,
    providerInstanceId: readRes.thread?.providerInstanceId,
    model: readRes.thread?.model,
  };
}

function isUsableIncomingThreadTitle(
  incomingTitle: string | undefined,
  currentBaseTitle: string | undefined,
): boolean {
  const incoming = incomingTitle?.trim();
  if (!incoming || incoming === currentBaseTitle) return false;
  if (isPlaceholderThreadTitle(incoming) && !isPlaceholderThreadTitle(currentBaseTitle)) {
    return false;
  }
  return true;
}

function resolveUsableThreadTitle(
  incomingTitle: string | undefined,
  currentBaseTitle: string | undefined,
): string | undefined {
  const incoming = incomingTitle?.trim();
  if (!incoming) return undefined;
  if (isPlaceholderThreadTitle(incoming) && !isPlaceholderThreadTitle(currentBaseTitle)) {
    return undefined;
  }
  return incoming;
}

function latestThreadRun(readRes: T3ThreadReadResult) {
  const runs = readRes.recentRuns ?? readRes.runs ?? [];
  if (runs.length === 0) return undefined;
  return runs.reduce((best, cur) =>
    (cur.ordinal ?? 0) >= (best.ordinal ?? 0) ? cur : best,
  );
}

/** Model options come as `{ effort: "high" }` or as `[{ id: "effort", value: "high" }]`. */
export function formatModelOptions(options: unknown): string {
  const pairs = Array.isArray(options)
    ? options.map((option: { id?: unknown; value?: unknown }) => [option?.id, option?.value])
    : Object.entries(options ?? {});
  const text = pairs
    .filter(([id, value]) => id !== undefined && value !== undefined && typeof value !== "object")
    .map(([id, value]) => `${String(id)}=${String(value)}`)
    .join(", ");
  return text && ` (${text})`;
}

function extractModelAndEffortFromConfig(configRes: Record<string, unknown>): {
  model?: string;
  effort?: string;
} {
  const sel = configRes.modelSelection as
    | {
        model?: string;
        options?: Record<string, unknown> | Array<{ id: string; value: unknown }>;
      }
    | undefined;
  if (!sel) return {};
  let effort: string | undefined;
  const opts = sel.options;
  if (Array.isArray(opts)) {
    const match = opts.find((o) => (EFFORT_OPTION_KEYS as readonly string[]).includes(o.id));
    if (match?.value !== undefined) effort = String(match.value);
  } else if (opts && typeof opts === "object") {
    for (const key of EFFORT_OPTION_KEYS) {
      if (opts[key] !== undefined) {
        effort = String(opts[key]);
        break;
      }
    }
  }
  return { model: sel.model, effort };
}

const DRAFT_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface RenamableThreadChannel {
  id: string;
  name: string;
  setName(name: string): Promise<unknown>;
}

/**
 * Schedules Discord thread renames asynchronously without blocking callers
 * (such as `withThreadLock`). Discord enforces a strict 2-renames-per-10-minutes
 * rate limit on `PATCH /channels/{id}`, during which discord.js sleeps until
 * `Retry-After` expires. Coalescing ensures only the latest desired name is
 * applied once an in-flight rename completes.
 */
export class CoalescedThreadRenamer {
  private readonly pending = new Map<
    string,
    { channel: RenamableThreadChannel; desiredName: string }
  >();
  private readonly inFlight = new Set<string>();
  private stopped = false;

  constructor(
    private readonly onError?: (discordThreadId: string, desiredName: string, err: unknown) => void,
  ) {}

  schedule(channel: RenamableThreadChannel, desiredName: string): void {
    if (this.stopped) return;
    if (!this.inFlight.has(channel.id) && channel.name === desiredName) {
      this.pending.delete(channel.id);
      return;
    }
    this.pending.set(channel.id, { channel, desiredName });
    if (!this.inFlight.has(channel.id)) {
      void this.drain(channel.id);
    }
  }

  stop(): void {
    this.stopped = true;
    this.pending.clear();
  }

  private async drain(discordThreadId: string): Promise<void> {
    this.inFlight.add(discordThreadId);
    try {
      while (!this.stopped) {
        const next = this.pending.get(discordThreadId);
        if (!next) break;
        this.pending.delete(discordThreadId);
        if (next.channel.name === next.desiredName) continue;
        try {
          await next.channel.setName(next.desiredName);
        } catch (err) {
          this.onError?.(discordThreadId, next.desiredName, err);
        }
      }
    } finally {
      this.inFlight.delete(discordThreadId);
    }
  }
}

type UserMessageParams = Parameters<T3McpClient["sendMessage"]>[0];
type SentMessage = Awaited<ReturnType<T3McpClient["sendMessage"]>>;

/** A secret request shown in Discord. Kept in memory: after a restart the next poll posts a new card. */
interface SecretCard {
  id: string;
  discordThreadId: string;
  t3ThreadId: string;
  request: SecretRequest;
  message?: Message;
  /** An answer is on its way; polls must not close the card meanwhile. */
  busy?: boolean;
  createdAt: number;
}

export class DiscordT3Bridge {
  public readonly client: Client;
  private readonly activeTurns = new Map<string, ActiveTurnTracker>(); // keyed by t3ThreadId
  private readonly pausedTurns = new Map<string, ActiveTurnTracker>(); // turns waiting for an answer
  private readonly restartMessages = new Map<string, string[]>(); // t3ThreadId -> last messages sent with "restart"
  private readonly queuedFollowUpThreads = new Set<string>(); // t3ThreadIds with a recently queued follow-up
  private readonly syncLocks = new Map<string, Promise<void>>(); // keyed by t3ThreadId
  private readonly statusLocks = new Map<string, Promise<unknown>>(); // keyed by discordThreadId
  private readonly liveStatusMessages = new Map<string, Message>(); // keyed by discordThreadId
  private readonly threadRenamer: CoalescedThreadRenamer;
  private readonly startedAtMs = Date.now();
  private messageCatchUp: Promise<void> = Promise.resolve();
  private readonly takenMessageIds = new Set<string>();
  private readonly attemptedAutoAttachIds = new Set<string>();
  private activeLaunches = 0;
  private discoveryChain: Promise<void> = Promise.resolve();
  private readonly newThreadDrafts = new Map<string, NewThreadDraft>(); // keyed by draft.id
  private readonly modelSwitchDrafts = new Map<string, ModelSwitchDraft>(); // keyed by draft.id
  private readonly pendingQuestionDrafts = new Map<string, PendingQuestionDraft>(); // keyed by draft.id
  private updateRunning = false;
  private readonly prMergeDrafts = new Map<string, PrMergeDraft>(); // keyed by draft.id
  private readonly queueActionDrafts = new Map<string, QueueActionDraft>(); // keyed by draft.id
  private readonly scheduleActionDrafts = new Map<string, ScheduleActionDraft>(); // keyed by draft.id
  private readonly activePendingQuestions = new Map<
    string,
    { requestId: string; questionId: string; draftId?: string }
  >(); // keyed by t3ThreadId
  private readonly secretCards = new Map<string, SecretCard>(); // keyed by card.id
  private readonly notifiedQuestionKeys = new Set<string>(); // `${t3ThreadId}:${requestId}`
  private readonly threadIdRefs = new Map<string, string>(); // short ref -> full t3ThreadId (>100 chars)
  private readonly subagentInspectRefs = new Map<
    string,
    {
      childThreadId: string;
      environmentId?: string;
      environmentLabel?: string;
      parentDiscordChannelId: string;
      parentDiscordThreadId: string;
      taskDescription?: string;
    }
  >();
  private readonly projectCache = new Map<string, { fetchedAt: number; projects: T3Project[] }>();
  private readonly providerCache = new Map<
    string,
    { fetchedAt: number; providers: T3ProviderCapability[] }
  >();
  private readonly providerFetchInflight = new Map<string, Promise<T3ProviderCapability[]>>();
  private envCache: { fetchedAt: number; localId?: string; links: T3EnvironmentLink[] } | null =
    null;
  private backgroundSyncTimer: NodeJS.Timeout | null = null;
  private backgroundSyncInFlight = false;
  private resumeCheckTimer: NodeJS.Timeout | null = null;
  private resumeCheckInFlight = false;
  private readonly detectedLimitResets = new Map<
    string,
    { resetAtMs: number; windowLabel?: string; detectedAt: number }
  >();
  private lastDashboardRefreshAt = 0;
  private lastDashboardFingerprint = "";
  private dashboardRefreshInFlight = false;
  private cachedUsageLimits: { fetchedAt: number; lines: string[] } | null = null;
  private readonly lastKnownEnvReachable = new Map<string, boolean>();
  private readonly attemptedTitleRecovery = new Set<string>();
  private readonly voiceTranscriber: VoiceTranscriber;

  constructor(
    private readonly config: BotConfig,
    private readonly t3: T3McpClient,
    private readonly store: StateStore,
    private readonly logger: Logger,
  ) {
    setT3ThreadResolver((id) => this.store.getThreadByT3Id(id)?.discordThreadId);
    this.voiceTranscriber = new VoiceTranscriber({
      provider: this.config.voiceTranscribeProvider ?? "auto",
      elevenlabsApiKey: this.config.elevenlabsApiKey,
      language: this.config.voiceTranscribeLanguage,
      whisperPythonPath: this.config.whisperPythonPath,
      logger: this.logger,
    });

    this.threadRenamer = new CoalescedThreadRenamer((discordThreadId, desiredName, err) => {
      this.logger.debug("Failed to rename Discord thread", {
        discordThreadId,
        desiredName,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    // Hydrate persisted button stores so Question & Inspect Subagent buttons survive restarts
    for (const [hash, entry] of this.store.listSubagentInspectRefs?.() ?? []) {
      this.subagentInspectRefs.set(hash, entry);
    }
    for (const draft of this.store.listPendingQuestionDrafts?.() ?? []) {
      this.pendingQuestionDrafts.set(draft.id, draft);
    }

    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.MessageContent,
      ],
      partials: [Partials.Message, Partials.Reaction, Partials.User],
    });

    this.client.once(Events.ClientReady, (readyClient) => {
      this.logger.info("Discord bot logged in", {
        tag: readyClient.user.tag,
        guildId: this.config.discordGuildId,
        allowedUsers: this.config.allowedUserIds.size,
      });
      this.startMessageCatchUp();
      void this.stripStatusIconsFromActiveThreads();
      void this.reconcileDiscordThreadNames();
      void this.refreshOpsDashboard(true);
    });

    // A new session after a dropped connection: unlike a resume, Discord does not replay the gap.
    this.client.on(Events.ShardReady, () => {
      if (this.client.isReady()) this.startMessageCatchUp();
    });

    this.client.on(Events.InteractionCreate, (interaction) => {
      if (interaction.isAutocomplete()) {
        void this.handleAutocomplete(interaction);
      } else if (interaction.isChatInputCommand()) {
        void this.handleSlashCommand(interaction);
      } else if (interaction.isStringSelectMenu()) {
        void this.handleSelectMenu(interaction);
      } else if (interaction.isButton()) {
        void this.handleButton(interaction);
      } else if (interaction.isModalSubmit()) {
        void this.handleModalSubmit(interaction);
      }
    });

    this.client.on(Events.MessageCreate, (message) => {
      void this.receiveLiveMessage(message);
    });

    this.client.on(Events.MessageReactionAdd, (reaction, user) => {
      void this.handleMessageReactionAdd(reaction, user);
    });
  }

  async start(): Promise<void> {
    await this.client.login(this.config.discordToken);
    const triggerInitialSync = () => {
      void this.syncMappedThreadsFromT3();
      void this.processDueScheduledResumes();
    };
    if (this.client.isReady()) {
      triggerInitialSync();
    } else {
      this.client.once(Events.ClientReady, triggerInitialSync);
    }
    if (!this.backgroundSyncTimer) {
      this.backgroundSyncTimer = setInterval(() => {
        void this.syncMappedThreadsFromT3();
      }, this.config.eventFallbackPollMs);
    }
    if (!this.resumeCheckTimer) {
      this.resumeCheckTimer = setInterval(() => {
        void this.processDueScheduledResumes();
      }, 15_000);
    }
  }

  async stop(): Promise<void> {
    if (this.backgroundSyncTimer) {
      clearInterval(this.backgroundSyncTimer);
      this.backgroundSyncTimer = null;
    }
    if (this.resumeCheckTimer) {
      clearInterval(this.resumeCheckTimer);
      this.resumeCheckTimer = null;
    }
    for (const tracker of this.activeTurns.values()) {
      if (tracker.timer) clearInterval(tracker.timer);
    }
    this.activeTurns.clear();
    this.threadRenamer.stop();
    await this.client.destroy();
  }

  /**
   * Fires any persisted one-shot auto-resumes whose `runAt` timestamp has elapsed.
   */
  async processDueScheduledResumes(): Promise<void> {
    if (this.resumeCheckInFlight || !this.client.isReady()) return;
    const due = this.store
      .listScheduledResumes()
      .filter((r) => {
        const ts = Date.parse(r.runAt);
        return !Number.isFinite(ts) || ts <= Date.now();
      });
    if (due.length === 0) return;

    this.resumeCheckInFlight = true;
    try {
      for (const resume of due) {
        await this.withThreadLock(resume.t3ThreadId, async () => {
          const current = this.store.getScheduledResume(resume.discordThreadId);
          if (!current || current.createdAt !== resume.createdAt) return;
          await this.store.deleteScheduledResume(resume.discordThreadId);

          const binding = this.store.getThreadByDiscordId(resume.discordThreadId);
          if (!binding) return;
          const threadChannel = await this.getDiscordThreadChannel(binding.discordThreadId);
          if (!threadChannel) return;

          if (threadChannel.archived) {
            await threadChannel.setArchived(false).catch(() => undefined);
          }

          const reasonNote = resume.reason ? ` (${resume.reason})` : "";
          const silentThread = isThreadSilent(binding);
          await threadChannel
            .send({
              content: `⏰ **Resuming thread automatically**${reasonNote} — scheduled by <@${resume.requestedByUserId}>.`,
              ...(silentThread
                ? { flags: MessageFlags.SuppressNotifications, ...SILENT_MENTION_GUARD }
                : { allowedMentions: { parse: [] } }),
            })
            .catch(() => undefined);

          const statusMsg = await this.createOrReplaceStatusMessage(
            binding,
            threadChannel,
            "⏳ **Resuming thread…**",
          );
          try {
            await this.t3.sendMessage({
              threadId: binding.t3ThreadId,
              message: resume.prompt,
              mode: "auto",
              environmentId: binding.environmentId,
            });
            await this.markThreadEngaged(binding);
            this.startActiveTurnTracker(binding, threadChannel, undefined, statusMsg);
          } catch (err) {
            await this.clearStatusMessage(binding, threadChannel, statusMsg);
            await threadChannel
              .send({
                content: `🔴 **Auto-resume failed:** ${sanitizeErrorForDiscord(err)}`,
                ...(silentThread
                  ? { flags: MessageFlags.SuppressNotifications, ...SILENT_MENTION_GUARD }
                  : {}),
              })
              .catch(() => undefined);
          }
        });
      }
    } finally {
      this.resumeCheckInFlight = false;
    }
  }

  /**
   * 2-way background sync: picks up messages & replies initiated from the T3 Code
   * desktop/web/mobile UI on any mapped Discord thread and mirrors them into Discord.
   */
  private async syncMappedThreadsFromT3(): Promise<void> {
    if (this.backgroundSyncInFlight || !this.client.isReady()) return;
    this.backgroundSyncInFlight = true;
    try {
      const bindings = this.store.listThreadBindings();
      for (const binding of bindings) {
        if (this.activeTurns.has(binding.t3ThreadId)) continue;
        await this.withThreadLock(binding.t3ThreadId, async () => {
          if (this.activeTurns.has(binding.t3ThreadId)) return;
          try {
            const readRes = await readThreadPagesAfter(this.t3, {
              threadId: binding.t3ThreadId,
              view: "messages",
              afterPosition: binding.lastReadPosition,
              limit: 50,
              environmentId: binding.environmentId,
            });
            const rawItems = (readRes.items ?? readRes.messages ?? [])
              .filter((i) => typeof i.position === "number" && i.position > binding.lastReadPosition)
              .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

            const meta = readThreadMeta(readRes);
            if (isPlaceholderThreadTitle(binding.baseTitle)) {
              await this.maybeRecoverPlaceholderThreadTitle?.(binding, meta.title);
            }
            const latestRun = latestThreadRun(readRes);
            const status = meta.status ?? latestRun?.status;
            const settled = isSettledStatus(status);
            const waitingForInput = hasPendingInput(readRes, status);
            const waitingOnlyOnSubagents = isWaitingOnlyOnSubagents(readRes);
            const deliverCompletedAssistant = settled || waitingOnlyOnSubagents;

            const titleOrModelChanged =
              Boolean(meta.model && meta.model !== binding.currentModel) ||
              isUsableIncomingThreadTitle(meta.title, binding.baseTitle);

            if (rawItems.length === 0 && settled && !waitingForInput) {
              if (binding.statusMessageId || titleOrModelChanged) {
                const ch = await this.getDiscordThreadChannel(binding.discordThreadId);
                if (ch) {
                  if (binding.statusMessageId) {
                    await this.clearStatusMessage(binding, ch);
                  }
                  if (titleOrModelChanged) {
                    await this.refreshDiscordThreadNameFromT3(binding, ch, meta.title, meta.model);
                  }
                }
              }
              // An archived Discord thread cannot be renamed, so close it on the next round instead.
              if (!titleOrModelChanged) await this.closeIfSettledInT3(binding, readRes.thread);
              return;
            }

            const threadChannel = await this.getDiscordThreadChannel(binding.discordThreadId);
            if (!threadChannel) return;
            const silentThread = isThreadSilent(binding);

            // If background sync sees new assistant replies (e.g. a fast background-notification run
            // that completed between polls), check activity for `notification` dividers like
            // "Background activity updated" and `send_to_user` messages, so they appear in
            // Discord just like in T3 Code.
            let syncItems = rawItems;
            const hasNewAssistant = rawItems.some((i) => {
              const r = String(i.role ?? i.kind ?? i.type ?? "").toLowerCase();
              return r === "assistant" || r === "assistant_message" || r === "agent" || r === "model";
            });
            if (hasNewAssistant && deliverCompletedAssistant) {
              const activityRes = await readThreadPagesAfter(this.t3, {
                threadId: binding.t3ThreadId,
                view: "activity",
                afterPosition: binding.lastReadPosition,
                limit: 30,
                maxCharsPerItem: 500,
                environmentId: binding.environmentId,
              }).catch(() => undefined);
              const extraItems: T3ThreadMessageItem[] = [];
              for (const i of activityRes?.items ?? []) {
                if (
                  typeof i.position !== "number" ||
                  i.position <= binding.lastReadPosition ||
                  rawItems.some((r) => r.position === i.position)
                ) {
                  continue;
                }
                if (String(i.type ?? i.kind ?? "").toLowerCase() === "notification") {
                  extraItems.push(i);
                  continue;
                }
                let sent = extractSentToUser(i);
                if (sent?.cut) {
                  const text = await this.t3
                    .readFullItemText(binding.t3ThreadId, i, binding.environmentId, {
                      view: "activity",
                    })
                    .catch(() => undefined);
                  if (text) sent = extractSentToUser({ ...i, text, textTruncated: false }) ?? sent;
                }
                if (sent?.text) {
                  extraItems.push({
                    ...i,
                    type: "assistant_message",
                    text: sent.text,
                    textTruncated: false,
                  });
                }
              }
              if (extraItems.length > 0) {
                syncItems = [...rawItems, ...extraItems].sort(
                  (a, b) => (a.position ?? 0) - (b.position ?? 0),
                );
              }
            }

            let maxUserPos = binding.lastReadPosition;
            let externalUserMsgId: string | undefined;
            const lastSettledAssistantPos = settled
              ? syncItems.reduce((acc, item) => {
                  const role = String(item.role ?? item.kind ?? item.type ?? "").toLowerCase();
                  const isA =
                    role === "assistant" ||
                    role === "assistant_message" ||
                    role === "agent" ||
                    role === "model";
                  return isA && typeof item.position === "number" ? Math.max(acc, item.position) : acc;
                }, -1)
              : -1;
            let notifiedAssistant = false;
            for (const item of syncItems) {
              const role = String(item.role ?? item.kind ?? item.type ?? "").toLowerCase();
              const isUser = role === "user" || role === "user_message";
              const isNotification = role === "notification";
              const isAssistant =
                role === "assistant" ||
                role === "assistant_message" ||
                role === "agent" ||
                role === "model";

              if (isNotification) {
                const notifText = String(item.text ?? item.content ?? "").replace(/\s+/g, " ").trim();
                if (notifText) {
                  await threadChannel.send({
                    content: `-# ⚡ ${notifText}`,
                    flags: MessageFlags.SuppressNotifications,
                    allowedMentions: { parse: [] },
                  });
                }
                if (typeof item.position === "number" && item.position > maxUserPos) {
                  maxUserPos = item.position;
                }
              } else if (isUser) {
                const fullText = (
                  item.textTruncated
                    ? await this.t3.readFullItemText(binding.t3ThreadId, item, binding.environmentId)
                    : String(item.text ?? item.content ?? "")
                ).trim();
                const mirrored = formatExternalUserMessageForDiscord(
                  item,
                  fullText,
                  (t3Id) => this.store.getThreadByT3Id(t3Id)?.discordThreadId,
                );
                if (mirrored) {
                  const firstSent = await this.sendChunked(
                    threadChannel,
                    mirrored,
                    undefined,
                    { suppressNotifications: true },
                  );
                  if (firstSent?.id) {
                    externalUserMsgId = firstSent.id;
                  }
                }
                if (typeof item.position === "number" && item.position > maxUserPos) {
                  maxUserPos = item.position;
                }
              } else if (
                isAssistant &&
                deliverCompletedAssistant &&
                !IN_PROGRESS_ITEM_STATUSES.has(String(item.status ?? "").toLowerCase())
              ) {
                const fullText = (
                  item.textTruncated
                    ? await this.t3.readFullItemText(binding.t3ThreadId, item, binding.environmentId)
                    : String(item.text ?? item.content ?? "")
                ).trim();
                if (fullText) {
                  const isLastAssistant =
                    settled &&
                    typeof item.position === "number" &&
                    item.position === lastSettledAssistantPos;
                  await this.sendChunked(
                    threadChannel,
                    fullText,
                    isLastAssistant ? [buildCompletedTurnActionRow(binding.discordThreadId)] : undefined,
                    { suppressNotifications: notifiedAssistant || silentThread },
                  );
                  notifiedAssistant = true;
                }
                if (typeof item.position === "number" && item.position > maxUserPos) {
                  maxUserPos = item.position;
                }
              }
            }

            if (waitingForInput) {
              if (maxUserPos > binding.lastReadPosition) {
                await this.store.updateLastReadPosition(binding.discordThreadId, maxUserPos);
              }
              await this.clearStatusMessage(binding, threadChannel);
              await this.syncDiscordThreadName(binding, threadChannel, { status: "waiting" });
              await this.notifyPendingQuestions(binding, threadChannel);
            } else if (settled) {
              await this.clearStatusMessage(binding, threadChannel);
              const newMaxPos = highestPosition(readRes, maxUserPos);
              if (newMaxPos > binding.lastReadPosition) {
                await this.store.updateLastReadPosition(binding.discordThreadId, newMaxPos);
              }
              const settledKind: ThreadStatusKind =
                status === "failed"
                  ? "failed"
                  : status === "interrupted" || status === "cancelled"
                    ? "stopped"
                    : "idle";
              if (binding.currentStatus !== settledKind) {
                await this.syncDiscordThreadName(binding, threadChannel, { status: settledKind });
              }
            } else {
              const nextReadPos = waitingOnlyOnSubagents
                ? highestPosition(readRes, maxUserPos)
                : maxUserPos;
              if (nextReadPos > binding.lastReadPosition) {
                await this.store.updateLastReadPosition(binding.discordThreadId, nextReadPos);
              }
              const statusMsg = await this.createOrReplaceStatusMessage(binding, threadChannel);
              this.startActiveTurnTracker(binding, threadChannel, undefined, statusMsg, {
                replyToMessageId: externalUserMsgId,
              });
            }

            if (
              (meta.model && meta.model !== binding.currentModel) ||
              isUsableIncomingThreadTitle(meta.title, binding.baseTitle)
            ) {
              await this.refreshDiscordThreadNameFromT3(binding, threadChannel, meta.title, meta.model);
            }
          } catch (err) {
            this.logger.debug("Background thread sync failed", {
              t3ThreadId: binding.t3ThreadId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        });
      }

      await this.discoverAndAttachNewThreads();
      await this.refreshOpsDashboard(false);
    } finally {
      this.backgroundSyncInFlight = false;
    }
  }

  /**
   * Closes the Discord thread when its T3 Code thread was settled or archived there. Each settle
   * counts once, so a thread the user opens again in Discord stays open.
   */
  private async closeIfSettledInT3(
    binding: ThreadBinding,
    thread: T3ThreadReadResult["thread"],
  ): Promise<void> {
    if (!thread?.settled && !thread?.archived) return;
    const settle = thread.settledAt ?? "archived";
    if (binding.closedForSettle === settle) return;
    try {
      const channel = await this.client.channels.fetch(binding.discordThreadId);
      if (channel?.isThread() && !channel.archived) {
        await channel.setArchived(true, "Settled in T3 Code");
      }
    } catch (err) {
      // Give up if the thread is gone or the bot may not close it; retry anything else.
      const code = (err as { code?: unknown }).code;
      if (code !== 10003 && code !== 50001 && code !== 50013) throw err;
      this.logger.warn("Could not close a settled Discord thread", {
        discordThreadId: binding.discordThreadId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    await this.store.setClosedForSettle(binding.discordThreadId, settle);
  }

  /**
   * Discovers newly created T3 threads (e.g. task-generated or started in T3 Code UI)
   * for channels bound to a project and auto-attaches them to Discord.
   */
  discoverAndAttachNewThreads(): Promise<void> {
    // Serialized so a caller can rely on every listed thread being bound once this resolves.
    const run = this.discoveryChain.then(() => this.runThreadDiscovery());
    this.discoveryChain = run.catch(() => undefined);
    return run;
  }

  /**
   * A reply often links a thread it launched seconds ago, before the background
   * sync has attached it. Attach first so the link renders as a Discord mention.
   */
  private async attachLinkedThreads(readRes: T3ThreadReadResult): Promise<void> {
    const unbound = extractAssistantItems(readRes)
      .flatMap((item) => t3ThreadIdsInText(item.text))
      .some((id) => !this.store.getThreadByT3Id(id) && !this.attemptedAutoAttachIds.has(id));
    if (unbound) await this.discoverAndAttachNewThreads();
  }

  private async runThreadDiscovery(): Promise<void> {
    if (!this.client.isReady()) return;
    if (this.activeLaunches > 0) return;

    for (const channelBinding of this.store.listChannelProjects()) {
      if (!channelBinding.t3ProjectId) continue;
      if (this.activeLaunches > 0) return;

      try {
        const channel = await this.client.channels
          .fetch(channelBinding.discordChannelId)
          .catch(() => null);
        if (!isProjectChannel(channel)) continue;

        const threads = await this.t3.listThreads({
          projectId: channelBinding.t3ProjectId,
          environmentId: channelBinding.environmentId,
          limit: 10,
        });
        if (this.activeLaunches > 0) return;

        const minCreatedAtMs = Math.max(
          this.startedAtMs,
          Date.parse(channelBinding.updatedAt || "0") || 0,
        );

        for (const thread of threads) {
          if (!thread.threadId) continue;
          if (this.store.getThreadByT3Id(thread.threadId)) continue;
          if (this.attemptedAutoAttachIds.has(thread.threadId)) continue;

          if (thread.createdAt) {
            const createdAtMs = Date.parse(thread.createdAt);
            if (!Number.isNaN(createdAtMs) && createdAtMs < minCreatedAtMs) {
              continue;
            }
          }

          this.attemptedAutoAttachIds.add(thread.threadId);
          await this.attachThreadToChannel(
            channel,
            thread.threadId,
            undefined,
            channelBinding.environmentId,
            channelBinding.environmentLabel,
            { silent: true },
          );
        }
      } catch (err) {
        this.logger.debug("Auto-discovering unmapped threads failed", {
          discordChannelId: channelBinding.discordChannelId,
          t3ProjectId: channelBinding.t3ProjectId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private async getEnvironmentLinksCached(): Promise<{
    localId?: string;
    links: T3EnvironmentLink[];
  }> {
    const now = Date.now();
    if (this.envCache && now - this.envCache.fetchedAt < 30_000) {
      return { localId: this.envCache.localId, links: this.envCache.links };
    }
    const res = await this.t3.listEnvironmentLinks();
    this.envCache = { fetchedAt: now, localId: res.environmentId, links: res.links };
    return { localId: res.environmentId, links: res.links };
  }

  private getChannelContext(channel?: {
    id: string;
    parentId?: string | null;
    isThread?: () => boolean;
    parent?: { id: string; parentId?: string | null } | null;
  } | null): { textChannelId?: string; categoryId?: string } {
    if (!channel) return {};
    if (channel.isThread?.()) {
      return {
        textChannelId: channel.parentId ?? undefined,
        categoryId: channel.parent?.parentId ?? undefined,
      };
    }
    return {
      textChannelId: channel.id,
      categoryId: channel.parentId ?? undefined,
    };
  }

  private async resolveEnvironment(
    explicitInput?: string | null,
    channel?: {
      id: string;
      parentId?: string | null;
      isThread?: () => boolean;
      parent?: { id: string; parentId?: string | null } | null;
    } | null,
  ): Promise<{ environmentId?: string; label: string; notFound?: string }> {
    const trimmed = explicitInput?.trim();
    if (trimmed) {
      const lowered = trimmed.toLowerCase();
      if (isLocalEnvInput(lowered, this.config.localEnvLabel)) {
        return { environmentId: undefined, label: localEnvLabel(this.config.localEnvLabel) };
      }
      const { localId, links } = await this.getEnvironmentLinksCached().catch(() => ({
        localId: undefined,
        links: [] as T3EnvironmentLink[],
      }));
      if (localId && trimmed === localId) {
        return { environmentId: undefined, label: localEnvLabel(this.config.localEnvLabel) };
      }
      const match =
        links.find((l) => l.environmentId === trimmed) ??
        links.find((l) => l.label.toLowerCase() === lowered) ??
        links.find((l) => l.label.toLowerCase().includes(lowered));
      if (match) {
        return { environmentId: match.environmentId, label: match.label };
      }
      return { environmentId: undefined, label: localEnvLabel(this.config.localEnvLabel), notFound: trimmed };
    }

    const { textChannelId, categoryId } = this.getChannelContext(channel);
    if (textChannelId) {
      const bound = this.store.getChannelProject(textChannelId);
      if (bound?.environmentId) {
        return {
          environmentId: bound.environmentId,
          label: bound.environmentLabel ?? bound.environmentId,
        };
      }
      if (bound?.environmentLabel) {
        return { environmentId: undefined, label: bound.environmentLabel };
      }
    }

    if (categoryId) {
      const catBound = this.store.getCategoryEnvironment(categoryId);
      if (catBound) {
        return {
          environmentId: catBound.environmentId,
          label: catBound.environmentLabel,
        };
      }
    }

    return { environmentId: undefined, label: localEnvLabel(this.config.localEnvLabel) };
  }

  private async getProjectsCached(environmentId?: string): Promise<T3Project[]> {
    const key = environmentId ?? "__local__";
    const now = Date.now();
    const cached = this.projectCache.get(key);
    if (cached && now - cached.fetchedAt < 30_000) {
      return cached.projects;
    }
    const projects = await this.t3.listProjects(environmentId);
    this.projectCache.set(key, { fetchedAt: now, projects });
    return projects;
  }

  private async getEnabledProvidersCached(
    environmentId?: string,
    options?: { refresh?: boolean },
  ): Promise<T3ProviderCapability[]> {
    const key = environmentId ?? "__local__";
    const now = Date.now();
    const cached = this.providerCache.get(key);
    if (!options?.refresh && cached && now - cached.fetchedAt < 60_000) {
      return cached.providers;
    }
    // Serve stale catalog immediately so Discord picker clicks aren't blocked on MCP.
    if (!options?.refresh && cached) {
      void this.fetchEnabledProviders(key, environmentId, false).catch((err) => {
        this.logger.debug("Background provider refresh failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
      return cached.providers;
    }
    return this.fetchEnabledProviders(key, environmentId, Boolean(options?.refresh));
  }

  private fetchEnabledProviders(
    cacheKey: string,
    environmentId: string | undefined,
    refresh: boolean,
  ): Promise<T3ProviderCapability[]> {
    const inflightKey = `${cacheKey}:${refresh ? "refresh" : "get"}`;
    const existing = this.providerFetchInflight.get(inflightKey);
    if (existing) return existing;
    const promise = (async () => {
      const caps = await this.t3.getCapabilities({
        environmentId,
        refresh,
      });
      const providers = (caps.providers ?? []).filter(
        (p) =>
          (p.models?.length ?? 0) > 0 &&
          !(p.constraints ?? []).some((c) => c.toLowerCase().includes("disabled")),
      );
      this.providerCache.set(cacheKey, { fetchedAt: Date.now(), providers });
      return providers;
    })().finally(() => {
      if (this.providerFetchInflight.get(inflightKey) === promise) {
        this.providerFetchInflight.delete(inflightKey);
      }
    });
    this.providerFetchInflight.set(inflightKey, promise);
    return promise;
  }

  private async catalogForDraft(
    draft: { environmentId?: string; catalog?: ModelCatalogEntry[] },
    options?: { refresh?: boolean },
  ): Promise<ModelCatalogEntry[]> {
    if (!options?.refresh && draft.catalog && draft.catalog.length > 0) {
      return draft.catalog;
    }
    const providers = await this.getEnabledProvidersCached(draft.environmentId, options);
    const catalog = buildModelCatalog(providers);
    draft.catalog = catalog;
    return catalog;
  }

  private async resolveModelOptions(
    providerId: string,
    modelId: string,
    effortValue?: string,
    environmentId?: string,
    extraOptions?: Record<string, string | boolean>,
  ): Promise<Record<string, unknown> | undefined> {
    const out: Record<string, unknown> = {};
    if (extraOptions) {
      for (const [k, v] of Object.entries(extraOptions)) {
        out[k] = v;
      }
    }
    if (effortValue) {
      const providers = await this.getEnabledProvidersCached(environmentId).catch(() => []);
      const prov = providers.find((p) => p.providerInstanceId === providerId);
      const mod = prov?.models?.find((m) => m.id === modelId);
      const effortOpt = mod?.options?.find((o) =>
        (EFFORT_OPTION_KEYS as readonly string[]).includes(o.id),
      );
      const key =
        effortOpt?.id ??
        (providerId === "antigravity"
          ? "thought_level"
          : providerId === "opencode"
            ? "variant"
            : providerId === "codex"
              ? "reasoningEffort"
              : "effort");
      out[key] = effortValue;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  private async resolveProject(
    input: string,
    environmentId?: string,
  ): Promise<T3Project | undefined> {
    const projects = await this.getProjectsCached(environmentId);
    const lowered = input.trim().toLowerCase();
    return (
      projects.find((p) => p.id === input.trim()) ??
      projects.find((p) => p.title.toLowerCase() === lowered) ??
      projects.find((p) => p.title.toLowerCase().includes(lowered))
    );
  }

  private async withThreadLock(t3ThreadId: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.syncLocks.get(t3ThreadId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.syncLocks.set(t3ThreadId, next);
    try {
      await next;
    } finally {
      if (this.syncLocks.get(t3ThreadId) === next) {
        this.syncLocks.delete(t3ThreadId);
      }
    }
  }

  private async stripStatusIconsFromActiveThreads(): Promise<void> {
    try {
      const guild = await this.client.guilds.fetch(this.config.discordGuildId);
      const active = await guild.channels.fetchActiveThreads();
      let cleanedCount = 0;
      for (const thread of active.threads.values()) {
        if (thread.archived) continue;
        const binding = this.store.getThreadByDiscordId(thread.id);
        if (binding?.currentStatus === "failed" && thread.name.startsWith("❌ ")) {
          continue;
        }
        const stripped = stripThreadStatusPrefix(thread.name);
        if (stripped && stripped !== thread.name) {
          this.threadRenamer.schedule(thread, stripped);
          cleanedCount += 1;
        }
      }
      if (cleanedCount > 0) {
        this.logger.info("Scheduled removal of legacy status icons from active threads", {
          count: cleanedCount,
        });
      }
    } catch (err) {
      this.logger.warn("Failed to strip status icons from active threads", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async syncDiscordThreadName(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    next: { title?: string; model?: string; effort?: string; status?: ThreadStatusKind },
  ): Promise<void> {
    const candidateTitle = next.title?.trim();
    const keepExistingTitle =
      Boolean(candidateTitle) &&
      isPlaceholderThreadTitle(candidateTitle) &&
      !isPlaceholderThreadTitle(binding.baseTitle);
    const baseTitle = keepExistingTitle
      ? binding.baseTitle ?? threadChannel.name
      : candidateTitle || binding.baseTitle || threadChannel.name;
    const model = next.model ?? binding.currentModel;
    const effort = next.effort !== undefined ? next.effort : binding.currentEffort;
    const status = next.status ?? binding.currentStatus;
    const desiredName = buildDiscordThreadName({ title: baseTitle, model, effort, status });

    await this.store.updateThreadDisplayMeta(binding.discordThreadId, {
      baseTitle,
      currentModel: model,
      currentEffort: effort,
      currentStatus: status,
    });

    if (threadChannel.name !== desiredName) {
      this.threadRenamer.schedule(threadChannel, desiredName);
    }
  }

  private async refreshDiscordThreadNameFromT3(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    fallbackTitle?: string,
    fallbackModel?: string,
    status?: ThreadStatusKind,
  ): Promise<void> {
    const configRes = await this.t3
      .configureThread({ threadId: binding.t3ThreadId, environmentId: binding.environmentId })
      .catch(() => ({}));
    const { model, effort } = extractModelAndEffortFromConfig(configRes);
    await this.syncDiscordThreadName(binding, threadChannel, {
      title: fallbackTitle,
      model: model ?? fallbackModel,
      effort: effort ?? "",
      ...(status ? { status } : {}),
    });
  }

  private async tryRenameT3ThreadTitle(
    threadId: string,
    title: string,
    environmentId?: string,
  ): Promise<string | undefined> {
    try {
      const res = await this.t3.updateThread({
        threadId,
        action: "rename",
        title,
        environmentId,
      });
      const resolved =
        (typeof res.title === "string" && res.title.trim()) ||
        (typeof res.thread?.title === "string" && res.thread.title.trim()) ||
        "";
      return resolved || title;
    } catch (err) {
      this.logger.warn("Failed to apply fallback T3 thread title", {
        threadId,
        error: err instanceof Error ? err.message : String(err),
      });
      return undefined;
    }
  }

  private async maybeRecoverPlaceholderThreadTitle(
    binding: ThreadBinding,
    metaTitle?: string,
  ): Promise<void> {
    if (!isPlaceholderThreadTitle(binding.baseTitle)) return;
    if (metaTitle && !isPlaceholderThreadTitle(metaTitle)) return;
    if (this.attemptedTitleRecovery.has(binding.t3ThreadId)) return;
    this.attemptedTitleRecovery.add(binding.t3ThreadId);
    try {
      const readRes = await this.t3.readThread({
        threadId: binding.t3ThreadId,
        view: "messages",
        afterPosition: -1,
        limit: 8,
        maxCharsPerItem: 2000,
        environmentId: binding.environmentId,
      });
      const items = (readRes.items ?? readRes.messages ?? [])
        .filter((item) => typeof item.position === "number")
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      const firstUser = items.find((item) => {
        const role = String(item.role ?? item.kind ?? item.type ?? "").toLowerCase();
        const text = String(item.text ?? item.content ?? "").trim();
        return (role === "user" || role === "user_message") && text.length > 0;
      });
      const promptText = String(firstUser?.text ?? firstUser?.content ?? "").trim();
      const fallbackTitle = deriveFallbackThreadTitle(promptText) || DEFAULT_FALLBACK_THREAD_TITLE;
      const finalTitle =
        (await this.tryRenameT3ThreadTitle(
          binding.t3ThreadId,
          fallbackTitle,
          binding.environmentId,
        )) ?? fallbackTitle;
      const threadChannel = await this.getDiscordThreadChannel(binding.discordThreadId);
      if (threadChannel) {
        await this.syncDiscordThreadName(binding, threadChannel, { title: finalTitle });
        this.logger.info("Recovered placeholder Discord thread title from first prompt", {
          discordThreadId: binding.discordThreadId,
          t3ThreadId: binding.t3ThreadId,
          title: finalTitle,
        });
      }
    } catch (err) {
      this.logger.debug("Fallback title recovery failed", {
        t3ThreadId: binding.t3ThreadId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async reconcileDiscordThreadNames(): Promise<void> {
    try {
      const bindings = this.store.listThreadBindings();
      let scheduled = 0;
      for (const binding of bindings) {
        if (!binding.baseTitle || isPlaceholderThreadTitle(binding.baseTitle)) continue;
        const threadChannel = await this.getDiscordThreadChannel(binding.discordThreadId);
        if (!threadChannel || threadChannel.archived) continue;
        const desiredName = buildDiscordThreadName({
          title: binding.baseTitle,
          model: binding.currentModel,
          effort: binding.currentEffort,
          status: binding.currentStatus,
        });
        if (threadChannel.name !== desiredName) {
          this.threadRenamer.schedule(threadChannel, desiredName);
          scheduled += 1;
        }
      }
      if (scheduled > 0) {
        this.logger.info("Scheduled Discord thread name reconciliation", { count: scheduled });
      }
    } catch (err) {
      this.logger.warn("Failed to reconcile Discord thread names", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async getDiscordThreadChannel(discordThreadId: string): Promise<ThreadChannel | null> {
    try {
      const ch = await this.client.channels.fetch(discordThreadId);
      if (ch && ch.isThread()) return ch;
    } catch (err) {
      this.logger.warn("Failed to fetch Discord thread", {
        discordThreadId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return null;
  }

  /**
   * Loads a media file named by the agent: from disk for the local environment,
   * over SSH for a linked one with a `REMOTE_FILE_SSH` route.
   */
  private async loadMediaFile(
    binding: ThreadBinding | undefined,
    filePath: string,
  ): Promise<AttachmentBuilder | undefined> {
    const name = path.win32.basename(filePath);
    try {
      if (!binding?.environmentId) {
        const stat = await fs.stat(filePath);
        if (!stat.isFile() || stat.size === 0 || stat.size > 24 * 1024 * 1024) return undefined;
        return new AttachmentBuilder(filePath, { name });
      }
      const hops = this.remoteHops(binding);
      if (!hops) return undefined;
      const data = await readRemoteFile(hops, filePath);
      return data.length > 0 ? new AttachmentBuilder(data, { name }) : undefined;
    } catch (err) {
      this.logger.warn("Could not load media file", {
        t3ThreadId: binding?.t3ThreadId,
        file: name,
        error: err instanceof Error ? err.message.slice(0, 300) : String(err),
      });
      return undefined;
    }
  }

  private async sendChunked(
    channel: {
      send: (options: Record<string, unknown>) => Promise<unknown>;
    },
    text: string,
    components?: ActionRowBuilder<MessageActionRowComponentBuilder>[],
    opts?: {
      suppressNotifications?: boolean;
      replyToMessageId?: string;
      showSeparator?: boolean;
      workedForMs?: number;
    },
  ): Promise<Message | undefined> {
    // Extract local media embeds (`![alt](/abs/path/file.ext)`) so Discord renders images, video, and audio natively
    const mediaExts = new Set([
      ".png",
      ".jpg",
      ".jpeg",
      ".gif",
      ".webp",
      ".mp4",
      ".mov",
      ".webm",
      ".mp3",
      ".wav",
      ".ogg",
      ".m4a",
    ]);
    const filesToAttach: string[] = [];
    const seenPaths = new Set<string>();
    // POSIX (`/a/b.png`) or Windows (`C:/a/b.png`, `file:///C:/a/b.png`) paths.
    const embedRegex = /!\[[^\]]*\]\((?:file:\/\/)?(\/?[A-Za-z]:[\\/][^)\n]+|\/[^)\s]+)\)/g;
    const toFilePath = (raw: string) => raw.replace(/^\/(?=[A-Za-z]:)/, "");
    for (const match of text.matchAll(embedRegex)) {
      const filePath = toFilePath(match[1]!);
      if (!mediaExts.has(path.extname(filePath).toLowerCase())) continue;
      if (!seenPaths.has(filePath)) {
        seenPaths.add(filePath);
        filesToAttach.push(filePath);
      }
    }

    const channelId = (channel as { id?: string }).id;
    const binding =
      channelId && filesToAttach.length > 0 ? this.store.getThreadByDiscordId(channelId) : undefined;
    const loaded = new Map<string, AttachmentBuilder>();
    for (const filePath of filesToAttach.slice(0, 10)) {
      const file = await this.loadMediaFile(binding, filePath);
      if (file) loaded.set(filePath, file);
    }
    const validFiles = [...loaded.values()];

    // Attached embeds leave the text; the rest say so instead of vanishing.
    const stripEmbeds = (value: string) =>
      value.replace(embedRegex, (fullMatch, rawPath: string) => {
        const filePath = toFilePath(rawPath);
        if (!mediaExts.has(path.extname(filePath).toLowerCase())) return fullMatch;
        return loaded.has(filePath) ? "" : `\`${path.win32.basename(filePath)}\` (not available)`;
      });
    const cleanedText = stripEmbeds(text);

    const workedHeader =
      opts?.showSeparator && typeof opts.workedForMs === "number" && opts.workedForMs >= 1000
        ? `-# Worked for ${formatWorkedDuration(opts.workedForMs)}`
        : undefined;

    const sections = splitMarkdownByDividers(cleanedText);
    const suppressNotifications = Boolean(opts?.suppressNotifications);
    const mentionGuard = suppressNotifications ? SILENT_MENTION_GUARD : {};
    const replyOpts = opts?.replyToMessageId
      ? {
          reply: { messageReference: opts.replyToMessageId, failIfNotExists: false },
          allowedMentions: {
            repliedUser: false,
            ...(suppressNotifications ? { parse: [] } : {}),
          },
        }
      : mentionGuard;

    // Discord always renders a message's attachments BELOW its text, so a reply that mixes
    // text and media is split into ordered segments: text message(s), media message, more text.
    const segments: Array<{ kind: "text"; text: string } | { kind: "media"; files: AttachmentBuilder[] }> = [];
    {
      let cursor = 0;
      for (const match of text.matchAll(embedRegex)) {
        const filePath = toFilePath(match[1]!);
        const file = loaded.get(filePath);
        const index = match.index ?? 0;
        if (!file) continue;
        if (index > cursor) segments.push({ kind: "text", text: stripEmbeds(text.slice(cursor, index)) });
        const prev = segments[segments.length - 1];
        if (prev?.kind === "media") prev.files.push(file);
        else segments.push({ kind: "media", files: [file] });
        cursor = index + match[0].length;
      }
      if (cursor > 0 && cursor < text.length) segments.push({ kind: "text", text: stripEmbeds(text.slice(cursor)) });
    }
    const hasMediaSegments = segments.some((segment) => segment.kind === "media");
    const hasTextSegments = segments.some(
      (segment) => segment.kind === "text" && segment.text.trim().length > 0,
    );

    if (hasMediaSegments && hasTextSegments) {
      const lastTextIndex = segments.findLastIndex(
        (segment) => segment.kind === "text" && segment.text.trim().length > 0,
      );
      let firstSent: Message | undefined;
      let sentAnyMessage = false;
      let workedSent = false;
      for (let sIdx = 0; sIdx < segments.length; sIdx++) {
        const segment = segments[sIdx]!;
        if (segment.kind === "media") {
          await channel.send({
            files: segment.files.slice(0, 10),
            flags: MessageFlags.SuppressNotifications,
          });
          continue;
        }
        if (!segment.text.trim()) continue;
        const segSections = splitMarkdownByDividers(segment.text);
        for (let gIdx = 0; gIdx < segSections.length; gIdx++) {
          if (gIdx > 0) {
            await channel.send(buildDividerSeparatorPayload() as unknown as Record<string, unknown>);
          }
          const workedPrefix = !workedSent && workedHeader ? `${workedHeader}\n` : "";
          workedSent = true;
          const chunks = chunkMarkdownForDiscord(`${workedPrefix}${segSections[gIdx]!}`);
          for (let i = 0; i < chunks.length; i++) {
            const isFirstOverall = !sentAnyMessage;
            const isLastTextChunk = sIdx === lastTextIndex && i === chunks.length - 1;
            const silent = suppressNotifications || !isFirstOverall;
            const sent = await channel.send({
              content: chunks[i],
              ...(isLastTextChunk && components && components.length > 0 ? { components } : {}),
              ...(silent ? { flags: MessageFlags.SuppressNotifications } : {}),
              ...(isFirstOverall ? replyOpts : mentionGuard),
            });
            sentAnyMessage = true;
            if (isFirstOverall) firstSent = sent as Message | undefined;
          }
        }
      }
      return firstSent;
    }

    if (sections.length === 0 && validFiles.length > 0) {
      const sent = await channel.send({
        ...(workedHeader ? { content: workedHeader } : {}),
        files: validFiles.slice(0, 10),
        ...(components && components.length > 0 ? { components } : {}),
        ...(suppressNotifications ? { flags: MessageFlags.SuppressNotifications } : {}),
        ...mentionGuard,
        ...replyOpts,
      });
      return sent as Message | undefined;
    }

    // Long text-only replies (>6,000 chars) arrive as a clean preview + attached `.md` file
    if (validFiles.length === 0) {
      const longReport = buildLongReportAttachment(cleanedText);
      if (longReport) {
        const previewText = workedHeader ? `${workedHeader}\n${longReport.preview}` : longReport.preview;
        const sent = await channel.send({
          content: previewText.slice(0, 2000),
          files: [new AttachmentBuilder(longReport.buffer, { name: longReport.fileName })],
          ...(components && components.length > 0 ? { components } : {}),
          ...(suppressNotifications ? { flags: MessageFlags.SuppressNotifications } : {}),
          ...replyOpts,
        });
        return sent as Message | undefined;
      }
    }

    const sectionChunkGroups: string[][] = [];
    for (let sIdx = 0; sIdx < sections.length; sIdx++) {
      const rawSection =
        sIdx === 0 && workedHeader ? `${workedHeader}\n${sections[sIdx]!}` : sections[sIdx]!;
      const chunks = chunkMarkdownForDiscord(rawSection);
      if (chunks.length > 0) {
        sectionChunkGroups.push(chunks);
      }
    }

    let firstSent: Message | undefined;
    let sentAnyMessage = false;
    for (let gIdx = 0; gIdx < sectionChunkGroups.length; gIdx++) {
      if (gIdx > 0) {
        await channel.send(buildDividerSeparatorPayload() as unknown as Record<string, unknown>);
      }
      const chunks = sectionChunkGroups[gIdx]!;
      const isLastGroup = gIdx === sectionChunkGroups.length - 1;
      for (let i = 0; i < chunks.length; i++) {
        const isFirstOverall = !sentAnyMessage;
        const isLastOverall = isLastGroup && i === chunks.length - 1;
        const silent = suppressNotifications || !isFirstOverall;
        const sent = await channel.send({
          content: chunks[i],
          ...(isLastOverall && validFiles.length > 0 ? { files: validFiles.slice(0, 10) } : {}),
          ...(isLastOverall && components && components.length > 0 ? { components } : {}),
          ...(silent ? { flags: MessageFlags.SuppressNotifications } : {}),
          ...(isFirstOverall ? replyOpts : mentionGuard),
        });
        sentAnyMessage = true;
        if (isFirstOverall) firstSent = sent as Message | undefined;
      }
    }
    return firstSent;
  }

  // --- MCP Event Handler (Real-Time Push) ---

  async handleMilestoneEvent(
    eventType: T3MilestoneEventType,
    occurrence: McpEventOccurrence,
  ): Promise<void> {
    const t3ThreadId = occurrence.data.threadId;
    if (!t3ThreadId) return;

    const binding = this.store.getThreadByT3Id(t3ThreadId);
    if (!binding) {
      // Thread is not mapped to any Discord thread; ignore silently.
      return;
    }

    this.logger.info("Received T3 milestone event for mapped thread", {
      eventType,
      t3ThreadId,
      discordThreadId: binding.discordThreadId,
      status: occurrence.data.status,
      inputKind: occurrence.data.inputKind,
    });

    await this.withThreadLock(t3ThreadId, async () => {
      const threadChannel = await this.getDiscordThreadChannel(binding.discordThreadId);
      if (!threadChannel) return;

      if (eventType === "thread.run_settled") {
        await this.syncNewAssistantMessages(binding, threadChannel, {
          settledStatus: occurrence.data.status ?? "completed",
          errorMessage: occurrence.data.error,
        });
      } else if (eventType === "thread.needs_input") {
        await this.handleNeedsInput(binding, threadChannel, occurrence);
      } else if (eventType === "thread.input_resolved") {
        const silentThread = isThreadSilent(binding);
        await threadChannel.send({
          content: "🟢 Input/approval resolved — agent is resuming.",
          ...(silentThread
            ? { flags: MessageFlags.SuppressNotifications, ...SILENT_MENTION_GUARD }
            : {}),
        });
        this.startActiveTurnTracker(binding, threadChannel);
      }
    });
  }

  private registerSubagentInspectRef(
    binding: ThreadBinding,
    childThreadId: string,
    taskDescription?: string,
  ): string {
    const hash = crypto
      .createHash("sha256")
      .update(`${binding.environmentId ?? "local"}:${childThreadId}`)
      .digest("hex")
      .slice(0, 16);
    const entry = {
      childThreadId,
      environmentId: binding.environmentId,
      environmentLabel: binding.environmentLabel,
      parentDiscordChannelId: binding.discordChannelId,
      parentDiscordThreadId: binding.discordThreadId,
      taskDescription,
    };
    this.subagentInspectRefs.set(hash, entry);
    void this.store.setSubagentInspectRef?.(hash, entry)?.catch(() => undefined);
    if (this.subagentInspectRefs.size > 500) {
      const oldest = this.subagentInspectRefs.keys().next().value;
      if (oldest) this.subagentInspectRefs.delete(oldest);
    }
    return hash;
  }

  private async buildSubagentStatusPreview(
    binding: ThreadBinding,
    pendingSubagents: T3PendingBackgroundTask[],
  ): Promise<{ body: string; buttons: InspectSubagentButtonSpec[] }> {
    const capped = pendingSubagents.slice(0, 4);
    const results = await Promise.all(
      capped.map(async (task) => {
        const desc = (task.description ?? "Background subagent").trim() || "Background subagent";
        let summary = "🟡 Working…";
        if (task.childThreadId) {
          try {
            const childRes = await this.t3.readThread({
              threadId: task.childThreadId,
              view: "activity",
              limit: 10,
              maxCharsPerItem: 1000,
              environmentId: binding.environmentId,
            });
            summary = summarizeSubagentActivity(childRes);
          } catch {
            summary = "🟡 Working…";
          }
        }
        return { task, desc, summary };
      }),
    );

    const buttons: InspectSubagentButtonSpec[] = [];
    for (const { task, desc } of results) {
      if (!task.childThreadId) continue;
      const ref = this.registerSubagentInspectRef(binding, task.childThreadId, desc);
      const label =
        results.length === 1
          ? "Inspect subagent"
          : `Inspect: ${desc.length > 30 ? `${desc.slice(0, 29)}…` : desc}`;
      buttons.push({ ref, label });
    }

    let body: string;
    if (results.length === 1) {
      const only = results[0]!;
      body = `🤖 **Subagent working:** ${only.desc}\n↳ ${only.summary}`;
    } else {
      const lines = results.map(({ desc, summary }) => `• **${desc}** — ${summary}`);
      if (pendingSubagents.length > capped.length) {
        lines.push(`• _…and ${pendingSubagents.length - capped.length} more_`);
      }
      body = `🤖 **Subagents working (${pendingSubagents.length}):**\n${lines.join("\n")}`;
    }

    return { body, buttons };
  }

  private async withStatusLock<T>(discordThreadId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.statusLocks.get(discordThreadId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.statusLocks.set(discordThreadId, next);
    try {
      return await next;
    } finally {
      if (this.statusLocks.get(discordThreadId) === next) {
        this.statusLocks.delete(discordThreadId);
      }
    }
  }

  private async clearStatusMessageLocked(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    trackerStatusMessage?: Message,
  ): Promise<void> {
    const deletedIds = new Set<string>();
    const deleteIfPresent = async (msg?: Message): Promise<void> => {
      if (!msg || deletedIds.has(msg.id)) return;
      deletedIds.add(msg.id);
      await msg.delete().catch(() => undefined);
    };

    await deleteIfPresent(trackerStatusMessage);
    const liveMsg = this.liveStatusMessages.get(binding.discordThreadId);
    this.liveStatusMessages.delete(binding.discordThreadId);
    await deleteIfPresent(liveMsg);

    if (binding.statusMessageId && !deletedIds.has(binding.statusMessageId)) {
      const stale = await threadChannel.messages
        .fetch(binding.statusMessageId)
        .catch(() => null);
      if (stale) {
        await stale.delete().catch(() => undefined);
      }
    }
    if (binding.statusMessageId) {
      await this.store.setStatusMessageId(binding.discordThreadId, undefined);
    }
  }

  private async createOrReplaceStatusMessage(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    content = "🟡 **Working…**",
    inspectSubagents?: InspectSubagentButtonSpec[],
  ): Promise<Message> {
    return this.withStatusLock(binding.discordThreadId, async () => {
      const existingTrackerMsg = this.activeTurns.get(binding.t3ThreadId)?.statusMessage;
      await this.clearStatusMessageLocked(binding, threadChannel, existingTrackerMsg);
      const msg = await threadChannel.send({
        ...(buildStatusContainerPayload({
          previewBody: content,
          isDelegating:
            Boolean(inspectSubagents && inspectSubagents.length > 0) ||
            content.startsWith("🤖"),
          actionRow: buildStopButtonRow(binding.discordThreadId, inspectSubagents),
        }) as Record<string, unknown>),
        ...(isThreadSilent(binding) ? SILENT_MENTION_GUARD : {}),
      } as never);
      this.liveStatusMessages.set(binding.discordThreadId, msg);
      await this.store.setStatusMessageId(binding.discordThreadId, msg.id);
      return msg;
    });
  }

  private async clearStatusMessage(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    trackerStatusMessage?: Message,
  ): Promise<void> {
    await this.withStatusLock(binding.discordThreadId, async () => {
      await this.clearStatusMessageLocked(binding, threadChannel, trackerStatusMessage);
    });
  }

  private async markThreadEngaged(binding: ThreadBinding): Promise<void> {
    if (!isThreadSilent(binding)) return;
    const store = this.store as StateStore & {
      setThreadSilent?: (discordThreadId: string, silent: boolean) => Promise<void>;
    };
    if (typeof store.setThreadSilent === "function") {
      await store.setThreadSilent(binding.discordThreadId, false).catch(() => undefined);
    }
    binding.silent = false;
  }

  private resolveNotifyUserId(binding: ThreadBinding): string | undefined {
    if (isThreadSilent(binding)) return undefined;
    if (binding.createdByUserId && binding.createdByUserId !== "auto") {
      return binding.createdByUserId;
    }
    if (this.config?.allowedUserIds?.size === 1) {
      return this.config.allowedUserIds.values().next().value;
    }
    return undefined;
  }

  private formatUserMentionPrefix(binding: ThreadBinding): string {
    const userId = this.resolveNotifyUserId(binding);
    return userId ? `<@${userId}> ` : "";
  }

  private async handleNeedsInput(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    occurrence: McpEventOccurrence,
  ): Promise<void> {
    const tracker = this.pauseActiveTurnTracker(binding.t3ThreadId);
    await this.clearStatusMessage(binding, threadChannel, tracker?.statusMessage);
    await this.syncDiscordThreadName(binding, threadChannel, { status: "waiting" });
    const notifyUserId = this.resolveNotifyUserId(binding);
    const mentionPrefix = notifyUserId ? `<@${notifyUserId}> ` : "";
    const silentThread = isThreadSilent(binding);
    const silentOpts = silentThread
      ? { flags: MessageFlags.SuppressNotifications, ...SILENT_MENTION_GUARD }
      : {};
    const inputKind = occurrence.data.inputKind;

    if (inputKind === "approval") {
      const linkLine = binding.t3ThreadLink ? `\nOpen in T3 Code: ${binding.t3ThreadLink}` : "";
      await threadChannel.send({
        content: `🔐 ${mentionPrefix}**Approval required in T3 Code**\nThe agent is paused waiting for your permission approval. For security, approvals must be granted in the T3 Code UI.${linkLine}`,
        ...silentOpts,
      });
      void this.postOpsInboxAlert({
        kind: "approval",
        title: "Approval required in T3 Code",
        detail: binding.baseTitle ?? threadChannel.name,
        discordThreadId: binding.discordThreadId,
        projectTitle: binding.t3ProjectTitle,
        environmentLabel: binding.environmentLabel ?? localEnvTag(this.config.localEnvLabel),
        mentionUserId: notifyUserId,
      });
      void this.refreshOpsDashboard(true);
      return;
    }

    // User question: inspect via t3_pending_request and render clickable option buttons when available
    const notified = await this.notifyPendingQuestions(binding, threadChannel);
    if (!notified) {
      await threadChannel.send({
        content: `🔔 ${mentionPrefix}**Agent is waiting for input.** Reply in this thread or use \`/answer\`.`,
        ...silentOpts,
      });
    }
    void this.postOpsInboxAlert({
      kind: "question",
      title: "Agent is waiting for your input",
      detail: binding.baseTitle ?? threadChannel.name,
      discordThreadId: binding.discordThreadId,
      projectTitle: binding.t3ProjectTitle,
      environmentLabel: binding.environmentLabel ?? localEnvTag(this.config.localEnvLabel),
      mentionUserId: notifyUserId,
    });
    void this.refreshOpsDashboard(true);
  }

  private async notifyPendingQuestions(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
  ): Promise<boolean> {
    const mentionPrefix = this.formatUserMentionPrefix(binding);
    const silentThread = isThreadSilent(binding);
    try {
      const pending = await this.t3.listPendingRequests(binding.t3ThreadId, binding.environmentId);
      if (pending.length === 0) return false;

      let sentAny = false;
      for (let idx = 0; idx < pending.length; idx++) {
        const req = pending[idx]!;
        const reqId = req.requestId ?? req.id ?? `#${idx + 1}`;
        const dedupeKey = `${binding.t3ThreadId}:${reqId}`;
        if (this.notifiedQuestionKeys.has(dedupeKey)) {
          sentAny = true;
          continue;
        }
        this.notifiedQuestionKeys.add(dedupeKey);
        if (this.notifiedQuestionKeys.size > 200) {
          const oldest = this.notifiedQuestionKeys.values().next().value;
          if (oldest) this.notifiedQuestionKeys.delete(oldest);
        }

        const firstQuestion = Array.isArray(req.questions) ? req.questions[0] : undefined;
        const choiceOptions =
          firstQuestion?.options
            ?.filter((o) => Boolean(o.label))
            .map((o) => ({ label: o.label, value: o.value ?? o.label })) ?? [];

        const body =
          Array.isArray(req.questions) && req.questions.length > 0
            ? req.questions
                .map((q) => {
                  const opts =
                    q.options
                      ?.map((o) => `  • **${o.label}**${o.description ? ` — ${o.description}` : ""}`)
                      .join("\n") ?? "";
                  const headerPrefix = q.header ? `**${q.header}:** ` : "";
                  return `${headerPrefix}${q.question ?? ""}${opts ? `\n${opts}` : ""}`;
                })
                .join("\n\n")
            : `**Question** (\`${reqId}\`): ${req.question ?? req.prompt ?? "Agent is waiting for input."}`;

        const hint =
          choiceOptions.length > 0
            ? "Click an option below, or just reply directly in this thread with a custom answer."
            : "Just reply directly in this thread to answer.";

        const fullContent = `🔔 ${mentionPrefix}**Agent needs your input**\n${body}\n\n${hint}`;

        const actualReqId = req.requestId ?? req.id;
        const questionId = firstQuestion?.id ?? "q0";
        if (choiceOptions.length > 0 && actualReqId) {
          this.pruneExpiredDrafts();
          const qDraft: PendingQuestionDraft = {
            id: crypto.randomBytes(6).toString("hex"),
            userId: binding.createdByUserId,
            discordThreadId: binding.discordThreadId,
            t3ThreadId: binding.t3ThreadId,
            environmentId: binding.environmentId,
            requestId: actualReqId,
            questionId,
            options: choiceOptions,
            createdAt: Date.now(),
          };
          this.pendingQuestionDrafts.set(qDraft.id, qDraft);
          void this.store.setPendingQuestionDraft?.(qDraft)?.catch(() => undefined);
          this.activePendingQuestions.set(binding.t3ThreadId, {
            requestId: actualReqId,
            questionId,
            draftId: qDraft.id,
          });
          const rows = buildQuestionButtonRows(qDraft);
          const chunks = chunkMarkdownForDiscord(fullContent);
          for (let c = 0; c < chunks.length; c++) {
            const isLast = c === chunks.length - 1;
            await threadChannel.send({
              content: chunks[c]!,
              ...(isLast ? { components: rows } : {}),
              ...(sentAny || c > 0 || silentThread
                ? { flags: MessageFlags.SuppressNotifications }
                : {}),
              ...(silentThread ? SILENT_MENTION_GUARD : {}),
            });
          }
        } else {
          if (actualReqId) {
            this.activePendingQuestions.set(binding.t3ThreadId, {
              requestId: actualReqId,
              questionId,
            });
          }
          await this.sendChunked(threadChannel, fullContent, undefined, {
            suppressNotifications: sentAny || silentThread,
          });
        }
        sentAny = true;
      }
      return sentAny;
    } catch (err) {
      this.logger.warn("Failed to fetch pending requests", {
        t3ThreadId: binding.t3ThreadId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  // --- Secret requests ---

  /** Posts a card for each secret the agent is waiting for, and updates it once the wait is over. */
  private async syncSecretRequests(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    readRes: T3ThreadReadResult,
  ): Promise<void> {
    for (const request of extractSecretRequests(readRes)) {
      const existing = [...this.secretCards.values()].find(
        (card) =>
          card.t3ThreadId === binding.t3ThreadId && card.request.itemId === request.itemId,
      );
      if (existing) {
        if (request.state !== "waiting" && !existing.busy) {
          await this.finishSecretCard(existing, request.state);
        }
        continue;
      }
      if (request.state !== "waiting") continue;

      const card: SecretCard = {
        id: crypto.randomBytes(6).toString("hex"),
        discordThreadId: binding.discordThreadId,
        t3ThreadId: binding.t3ThreadId,
        request,
        createdAt: Date.now(),
      };
      this.secretCards.set(card.id, card);
      const notifyUserId = this.resolveNotifyUserId(binding);
      try {
        card.message = await threadChannel.send({
          content: formatSecretRequestCard(request, this.formatUserMentionPrefix(binding)),
          components: [buildSecretRequestRow(card.id, request.url)],
          allowedMentions: { users: notifyUserId ? [notifyUserId] : [] },
          ...(isThreadSilent(binding)
            ? { flags: MessageFlags.SuppressNotifications, ...SILENT_MENTION_GUARD }
            : {}),
        });
      } catch (err) {
        this.secretCards.delete(card.id); // Try again on the next poll
        this.logger.warn("Could not post secret request card", {
          t3ThreadId: binding.t3ThreadId,
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
      void this.postOpsInboxAlert({
        kind: "question",
        title: "Agent needs a secret",
        detail: request.label,
        discordThreadId: binding.discordThreadId,
        projectTitle: binding.t3ProjectTitle,
        environmentLabel: binding.environmentLabel ?? localEnvTag(this.config.localEnvLabel),
        mentionUserId: notifyUserId,
      });
    }
  }

  private async finishSecretCard(card: SecretCard, state: SecretRequestState): Promise<void> {
    if (card.request.state !== "waiting") return;
    card.request = { ...card.request, state };
    await card.message
      ?.edit({
        content: formatSecretRequestCard(card.request),
        components: [],
        allowedMentions: { parse: [] },
      })
      .catch(() => undefined);
  }

  private async closeSecretCards(t3ThreadId: string): Promise<void> {
    for (const card of this.secretCards.values()) {
      if (card.t3ThreadId === t3ThreadId && !card.busy) await this.finishSecretCard(card, "closed");
    }
  }

  /**
   * Answers an agent that is blocked on a secret request. A steered message would only arrive
   * once the request times out, because T3 Code releases it early just for messages typed in its
   * own app. Restarting the turn closes the request and continues the same conversation.
   */
  private async sendSecretReply(binding: ThreadBinding, message: string): Promise<void> {
    await this.sendByRestart({
      threadId: binding.t3ThreadId,
      message,
      environmentId: binding.environmentId,
    });
    await this.markThreadEngaged(binding);
    const threadChannel = await this.getDiscordThreadChannel(binding.discordThreadId);
    if (threadChannel) {
      const statusMsg = await this.createOrReplaceStatusMessage(binding, threadChannel);
      this.startActiveTurnTracker(binding, threadChannel, undefined, statusMsg);
    }
  }

  private async sendByRestart(params: UserMessageParams): Promise<SentMessage> {
    try {
      const sent = await this.t3.sendMessage({ ...params, mode: "restart" });
      const recent = this.restartMessages.get(params.threadId) ?? [];
      this.restartMessages.set(params.threadId, [...recent, params.message.trim()].slice(-5));
      // T3 Code may report "queued" while it stops the old turn; this message is next either way.
      return { ...sent, status: sent?.status === "queued" ? "starting" : sent?.status };
    } catch {
      return this.t3.sendMessage({ ...params, mode: "auto" }); // The turn may have just ended
    }
  }

  /**
   * Sends what the user wrote. If the agent is blocked on a secret request, the message replaces
   * that wait, as it does in T3 Code's own app; otherwise it would not arrive until the wait ends.
   */
  private async sendUserMessage(params: UserMessageParams): Promise<SentMessage> {
    const mode = params.mode ?? "auto";
    if (!this.hasOpenSecretCard(params.threadId) || (mode !== "auto" && mode !== "steer")) {
      return this.t3.sendMessage(params);
    }
    const sent = await this.sendByRestart(params);
    await this.closeSecretCards(params.threadId);
    return sent;
  }

  /** True for a message that restarted a turn, so it never waited in the queue. */
  private restartedTurn(t3ThreadId: string, item: T3ThreadMessageItem): boolean {
    const kind = String(item.role ?? item.kind ?? item.type ?? "").toLowerCase();
    if (kind !== "user" && kind !== "user_message") return false;
    // The item may be cut off, so compare only its start.
    const start = stripT3McpUserWrapper(String(item.text ?? item.content ?? "")).slice(0, 200);
    return (
      start !== "" &&
      (this.restartMessages.get(t3ThreadId) ?? []).some((message) => message.startsWith(start))
    );
  }

  private hasOpenSecretCard(t3ThreadId: string): boolean {
    return [...this.secretCards.values()].some(
      (card) => card.t3ThreadId === t3ThreadId && card.request.state === "waiting" && !card.busy,
    );
  }

  /** Saves a secret to a private file on the machine where the thread runs. */
  private async saveSecretFile(
    binding: ThreadBinding,
    label: string,
    value: string,
  ): Promise<string> {
    const safeLabel = label.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 40) || "secret";
    const fileName = `secret-${Date.now()}-${crypto.randomBytes(4).toString("hex")}-${safeLabel}.txt`;
    if (binding.environmentId) {
      const hops = this.remoteHops(binding);
      if (!hops) {
        throw new Error(
          `This thread runs on another machine (${binding.environmentLabel ?? "linked environment"}). Add it to REMOTE_FILE_SSH so the secret can be saved there.`,
        );
      }
      return writeRemoteSecret(hops, fileName, value);
    }
    const secretsDir = path.join(path.dirname(this.config.statePath), "secrets");
    await fs.mkdir(secretsDir, { recursive: true, mode: 0o700 });
    const filePath = path.resolve(secretsDir, fileName);
    await fs.writeFile(filePath, value, { mode: 0o600 });
    return filePath;
  }

  private remoteHops(binding: { environmentId?: string; environmentLabel?: string }): readonly string[] | undefined {
    if (!binding.environmentId) return undefined;
    return (
      this.config.remoteFileHosts?.get((binding.environmentLabel ?? "").toLowerCase()) ??
      this.config.remoteFileHosts?.get(binding.environmentId.toLowerCase())
    );
  }

  private getOpenSecretCard(cardId: string): SecretCard | undefined {
    const card = this.secretCards.get(cardId);
    return card?.request.state === "waiting" && !card.busy ? card : undefined;
  }

  // --- Active-Turn Progress Tracking & Message Sync ---

  private startActiveTurnTracker(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    userMessage?: Message,
    statusMessage?: Message,
    opts?: { announceQueuedUserMessage?: boolean; replyToMessageId?: string },
  ): void {
    const existing =
      this.activeTurns.get(binding.t3ThreadId) ?? this.pausedTurns.get(binding.t3ThreadId);
    if (existing?.timer) clearInterval(existing.timer);
    this.pausedTurns.delete(binding.t3ThreadId);

    const tracker: ActiveTurnTracker = {
      discordThreadId: binding.discordThreadId,
      t3ThreadId: binding.t3ThreadId,
      statusMessage: statusMessage ?? existing?.statusMessage,
      userMessage: userMessage ?? existing?.userMessage,
      replyToMessageId:
        userMessage?.id ?? opts?.replyToMessageId ?? existing?.replyToMessageId,
      startedAt: Date.now(),
      lastTypingAt: Date.now(),
      activityCursor: Math.max(binding.lastReadPosition, existing?.activityCursor ?? -1),
      thinkingMessages: existing?.thinkingMessages ?? new Map(),
      thinkingTextCache: existing?.thinkingTextCache ?? new Map(),
      hydratedItemTexts: existing?.hydratedItemTexts ?? new Map(),
      attachedImageKeys: existing?.attachedImageKeys ?? new Set(),
      completedTraceKeys: existing?.completedTraceKeys ?? new Set(),
      deliveredAssistantKeys: existing?.deliveredAssistantKeys ?? new Set(),
      deliveredAssistantPositions: existing?.deliveredAssistantPositions ?? new Set(),
      announceQueuedUserMessage:
        opts?.announceQueuedUserMessage ?? existing?.announceQueuedUserMessage,
    };

    if (!isThreadSilent(binding)) {
      void threadChannel.sendTyping().catch(() => undefined);
    }

    tracker.timer = setInterval(() => {
      void this.pollActiveTurn(binding.t3ThreadId);
    }, this.config.activePollIntervalMs);

    this.activeTurns.set(binding.t3ThreadId, tracker);
    void this.refreshOpsDashboard(false);
  }

  /** Stops polling while the agent waits for an answer, but remembers what was already posted. */
  private pauseActiveTurnTracker(t3ThreadId: string): ActiveTurnTracker | undefined {
    const tracker = this.stopActiveTurnTracker(t3ThreadId);
    if (tracker) this.pausedTurns.set(t3ThreadId, { ...tracker, statusMessage: undefined });
    return tracker;
  }

  private stopActiveTurnTracker(t3ThreadId: string): ActiveTurnTracker | undefined {
    const tracker = this.activeTurns.get(t3ThreadId);
    if (tracker?.timer) {
      clearInterval(tracker.timer);
    }
    this.activeTurns.delete(t3ThreadId);
    return tracker;
  }

  private async hydrateTruncatedItems(
    binding: ThreadBinding,
    tracker: ActiveTurnTracker,
    readRes: T3ThreadReadResult,
  ): Promise<T3ThreadReadResult> {
    const rawItems = readRes.items ?? readRes.messages;
    if (!rawItems || rawItems.length === 0) return readRes;

    let mutated = false;
    const updatedItems = await Promise.all(
      rawItems.map(async (item) => {
        if (typeof item.position === "number" && item.position <= binding.lastReadPosition) {
          return item;
        }
        const key = item.itemId ?? item.id ?? `pos:${item.position ?? -1}`;
        if (tracker.completedTraceKeys.has(key)) {
          return item;
        }
        const cached = tracker.hydratedItemTexts.get(key);
        if (cached !== undefined) {
          mutated = true;
          return { ...item, text: cached, textTruncated: false };
        }
        if (
          !looksLikeTruncatedImageTrace(item) &&
          !looksLikeTruncatedHtmlRenderTrace(item) &&
          !extractSentToUser(item)?.cut
        ) {
          return item;
        }
        try {
          const fullText = await this.t3.readFullItemText(
            binding.t3ThreadId,
            item,
            binding.environmentId,
            { view: "activity", maxChunks: 200 },
          );
          if (String(item.status ?? "").toLowerCase() !== "running") {
            tracker.hydratedItemTexts.set(key, fullText);
            if (tracker.hydratedItemTexts.size > 20) {
              const oldest = tracker.hydratedItemTexts.keys().next().value;
              if (oldest !== undefined) tracker.hydratedItemTexts.delete(oldest);
            }
          }
          mutated = true;
          return { ...item, text: fullText, textTruncated: false };
        } catch (err) {
          this.logger.debug("Failed to hydrate truncated trace item", {
            t3ThreadId: binding.t3ThreadId,
            itemId: key,
            error: err instanceof Error ? err.message : String(err),
          });
          return item;
        }
      }),
    );

    if (!mutated) return readRes;
    return readRes.items
      ? { ...readRes, items: updatedItems }
      : { ...readRes, messages: updatedItems };
  }

  private async buildTraceAttachments(
    item: TraceItem,
    binding: ThreadBinding,
  ): Promise<{ files?: AttachmentBuilder[]; overrideContent?: string }> {
    if (item.htmlRenderSpec) {
      if (!item.completed) {
        return {};
      }
      const spec = item.htmlRenderSpec;
      let fallbackReason: string | undefined;
      try {
        const htmlContent = await resolveHtmlArtifactContent(spec, {
          isLocal: !binding.environmentId,
          t3UserdataDir: this.config.t3UserdataDir,
        });
        if (htmlContent) {
          const png = await renderHtmlToPng(htmlContent, {
            width: spec.width,
            height: spec.height,
            chromePath: this.config.chromePath,
          });
          const attachments: AttachmentBuilder[] = [
            new AttachmentBuilder(png, { name: slugifyArtifactFilename(spec.title, "png") }),
          ];
          if (isInteractiveHtmlArtifact(htmlContent)) {
            const standaloneHtml = Buffer.from(prepareHtmlForRender(htmlContent), "utf8");
            if (standaloneHtml.length <= 8 * 1024 * 1024) {
              attachments.push(
                new AttachmentBuilder(standaloneHtml, {
                  name: slugifyArtifactFilename(spec.title, "html"),
                }),
              );
            }
          }
          return {
            files: attachments,
            overrideContent: buildHtmlArtifactCaption({
              title: spec.title,
              t3WebUrl: this.config.t3WebUrl,
              t3ThreadId: binding.t3ThreadId,
              environmentId: binding.environmentId,
            }),
          };
        }
        fallbackReason = spec.filePath
          ? "remote HTML file not inline in trace"
          : "HTML source unavailable";
      } catch (err) {
        fallbackReason = "PNG render failed";
        this.logger.warn("Failed to render HTML artifact to PNG", {
          t3ThreadId: binding.t3ThreadId,
          title: spec.title,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return {
        overrideContent: buildHtmlArtifactFallbackMessage({
          title: spec.title,
          environmentLabel: binding.environmentLabel,
          t3WebUrl: this.config.t3WebUrl,
          t3ThreadId: binding.t3ThreadId,
          environmentId: binding.environmentId,
          reason: fallbackReason,
        }),
      };
    }

    if (item.images && item.images.length > 0) {
      const built: AttachmentBuilder[] = [];
      for (let idx = 0; idx < item.images.length; idx++) {
        const img = item.images[idx]!;
        try {
          const buf = Buffer.from(img.data, "base64");
          if (buf.length > 0 && buf.length <= 24 * 1024 * 1024) {
            built.push(
              new AttachmentBuilder(buf, {
                name: `trace-${idx + 1}.${imageExtFromMime(img.mimeType)}`,
              }),
            );
          }
        } catch {
          // ignore malformed base64
        }
      }
      if (built.length > 0) return { files: built };
    }

    if (item.localImagePaths?.length) {
      const localFiles: AttachmentBuilder[] = [];
      for (const imgPath of item.localImagePaths.slice(0, 4)) {
        const file = await this.loadMediaFile(binding, imgPath);
        if (file) localFiles.push(file);
      }
      if (localFiles.length > 0) return { files: localFiles };
    }

    return {};
  }

  private async syncThinkingHistory(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    tracker: ActiveTurnTracker,
    readRes: T3ThreadReadResult,
    maxPosition?: number,
    afterPosition?: number,
  ): Promise<boolean> {
    const hydratedReadRes = await this.hydrateTruncatedItems(binding, tracker, readRes);
    if (
      tracker.announceQueuedUserMessage &&
      (readRes.items ?? readRes.messages ?? []).some(
        (item) =>
          (item.position ?? -1) > (afterPosition ?? binding.lastReadPosition) &&
          this.restartedTurn(binding.t3ThreadId, item),
      )
    ) {
      tracker.announceQueuedUserMessage = false;
    }
    const traceItems = extractTraceItems(
      hydratedReadRes,
      afterPosition ?? binding.lastReadPosition,
      maxPosition,
      {
        includeUserMessages: maxPosition === undefined && Boolean(tracker.announceQueuedUserMessage),
        allowLocalImages: !binding.environmentId,
      },
    );
    let postedNewMessage = false;

    for (const item of traceItems) {
      if (tracker.completedTraceKeys.has(item.key)) continue;
      if (tracker.thinkingTextCache.get(item.key) === item.cacheKey) {
        if (item.completed) {
          tracker.completedTraceKeys.add(item.key);
          tracker.hydratedItemTexts.delete(item.key);
        }
        continue;
      }
      const chunks = item.chunks;
      if (chunks.length === 0) continue;

      const existingMsgs = tracker.thinkingMessages.get(item.key);
      if (!existingMsgs) {
        // Remove temporary bottom status bar so this permanent trace message lands above it
        if (tracker.statusMessage) {
          await this.clearStatusMessage(binding, threadChannel, tracker.statusMessage);
          tracker.statusMessage = undefined;
          tracker.lastPreviewHash = undefined;
        }
        const { files, overrideContent } = await this.buildTraceAttachments(item, binding);
        const effectiveChunks =
          overrideContent !== undefined ? [overrideContent, ...chunks.slice(1)] : chunks;
        const sent: Message[] = [];
        const useContainer = item.renderStyle === "container";
        for (let i = 0; i < effectiveChunks.length; i++) {
          const chunk = effectiveChunks[i]!;
          const chunkFiles = i === 0 ? files : undefined;
          const msg = useContainer
            ? await threadChannel.send({
                ...(buildTraceContainerPayload({
                  text: chunk,
                  files: chunkFiles,
                  accentColor: item.accentColor,
                  silent: true,
                }) as Record<string, unknown>),
                ...SILENT_MENTION_GUARD,
              } as never)
            : await threadChannel.send({
                content: chunk,
                flags: MessageFlags.SuppressNotifications,
                ...SILENT_MENTION_GUARD,
                ...(chunkFiles ? { files: chunkFiles } : {}),
              });
          sent.push(msg);
        }
        if (files && files.length > 0) {
          tracker.attachedImageKeys.add(item.key);
        }
        tracker.thinkingMessages.set(item.key, sent);
        tracker.thinkingTextCache.set(item.key, item.cacheKey);
        if (item.assistantItemKey) tracker.deliveredAssistantKeys.add(item.assistantItemKey);
        if (item.assistantPosition !== undefined) {
          tracker.deliveredAssistantPositions.add(item.assistantPosition);
        }
        if ((item.assistantItemKey || item.assistantPosition !== undefined) && sent.length > 0) {
          tracker.lastAssistantMessage = sent[sent.length - 1];
        }
        if (item.key.startsWith("queued-user:")) {
          tracker.announceQueuedUserMessage = false;
        }
        postedNewMessage = true;
      } else {
        const attachmentRes = !tracker.attachedImageKeys.has(item.key)
          ? await this.buildTraceAttachments(item, binding)
          : {};
        const files = attachmentRes.files;
        const effectiveChunks =
          attachmentRes.overrideContent !== undefined
            ? [attachmentRes.overrideContent, ...chunks.slice(1)]
            : chunks;
        const useContainer = item.renderStyle === "container";
        // Update the existing chunks for this same trace, appending overflow chunks if it grew
        for (let i = 0; i < effectiveChunks.length; i++) {
          const chunk = effectiveChunks[i]!;
          const existing = existingMsgs[i];
          if (existing) {
            if (useContainer) {
              const chunkFiles = i === 0 && files && files.length > 0 ? files : undefined;
              const edited = await existing
                .edit(
                  buildTraceContainerPayload({
                    text: chunk,
                    files: chunkFiles,
                    accentColor: item.accentColor,
                    includeFlags: false,
                  }) as never,
                )
                .then(() => true)
                .catch(() => false);
              if (chunkFiles) {
                if (!edited) {
                  await existing
                    .edit(
                      buildTraceContainerPayload({
                        text: chunk,
                        accentColor: item.accentColor,
                        includeFlags: false,
                      }) as never,
                    )
                    .catch(() => undefined);
                  await threadChannel
                    .send({
                      files: chunkFiles,
                      flags: MessageFlags.SuppressNotifications,
                      ...SILENT_MENTION_GUARD,
                    })
                    .catch(() => undefined);
                }
                tracker.attachedImageKeys.add(item.key);
              }
            } else if (i === 0 && files && files.length > 0) {
              const edited = await existing
                .edit({ content: chunk, files })
                .then(() => true)
                .catch(() => false);
              if (!edited) {
                if (existing.content !== chunk) {
                  await existing.edit({ content: chunk }).catch(() => undefined);
                }
                await threadChannel
                  .send({
                    files,
                    flags: MessageFlags.SuppressNotifications,
                    ...SILENT_MENTION_GUARD,
                  })
                  .catch(() => undefined);
              }
              tracker.attachedImageKeys.add(item.key);
            } else if (existing.content !== chunk) {
              await existing.edit({ content: chunk }).catch(() => undefined);
            }
          } else {
            if (tracker.statusMessage) {
              await this.clearStatusMessage(binding, threadChannel, tracker.statusMessage);
              tracker.statusMessage = undefined;
              tracker.lastPreviewHash = undefined;
            }
            const msg = useContainer
              ? await threadChannel.send({
                  ...(buildTraceContainerPayload({
                    text: chunk,
                    accentColor: item.accentColor,
                    silent: true,
                  }) as Record<string, unknown>),
                  ...SILENT_MENTION_GUARD,
                } as never)
              : await threadChannel.send({
                  content: chunk,
                  flags: MessageFlags.SuppressNotifications,
                  ...SILENT_MENTION_GUARD,
                });
            existingMsgs.push(msg);
            postedNewMessage = true;
          }
        }
        tracker.thinkingTextCache.set(item.key, item.cacheKey);
        if (
          (item.assistantItemKey || item.assistantPosition !== undefined) &&
          existingMsgs.length > 0
        ) {
          tracker.lastAssistantMessage = existingMsgs[existingMsgs.length - 1];
        }
      }

      if (item.completed) {
        tracker.completedTraceKeys.add(item.key);
        tracker.hydratedItemTexts.delete(item.key);
      }
    }

    return postedNewMessage;
  }

  private async pollActiveTurn(t3ThreadId: string): Promise<void> {
    const tracker = this.activeTurns.get(t3ThreadId);
    if (!tracker) return;

    if (Date.now() - tracker.startedAt > MAX_ACTIVE_TRACK_MS) {
      this.stopActiveTurnTracker(t3ThreadId);
      return;
    }

    const binding = this.store.getThreadByT3Id(t3ThreadId);
    if (!binding) {
      this.stopActiveTurnTracker(t3ThreadId);
      return;
    }

    await this.withThreadLock(t3ThreadId, async () => {
      if (!this.activeTurns.has(t3ThreadId)) return;
      const threadChannel = await this.getDiscordThreadChannel(binding.discordThreadId);
      if (!threadChannel) {
        this.stopActiveTurnTracker(t3ThreadId);
        return;
      }

      try {
        // Refresh native Discord "typing..." indicator every ~7.5s while active
        if (!isThreadSilent(binding) && Date.now() - (tracker.lastTypingAt ?? 0) >= 7500) {
          tracker.lastTypingAt = Date.now();
          void threadChannel.sendTyping().catch(() => undefined);
        }

        const readAfter = Math.max(binding.lastReadPosition, tracker.activityCursor ?? -1);
        const readRes = await readThreadPagesAfter(this.t3, {
          threadId: binding.t3ThreadId,
          view: "activity",
          afterPosition: readAfter,
          limit: 50,
          maxCharsPerItem: 2500,
          environmentId: binding.environmentId,
        });

        await this.attachLinkedThreads(readRes);

        const latestRun = latestThreadRun(readRes);
        const meta = readThreadMeta(readRes);
        const latestRunStatus = meta.status ?? latestRun?.status;
        const pendingSubagents = getPendingSubagents(readRes);

        if (!isSettledStatus(latestRunStatus) && !hasPendingInput(readRes, latestRunStatus)) {
          const nextTitle = resolveUsableThreadTitle(meta.title, binding.baseTitle);
          const nextModel = meta.model?.trim() || undefined;
          const titleOrModelChanged =
            Boolean(nextTitle && nextTitle !== binding.baseTitle) ||
            Boolean(nextModel && nextModel !== binding.currentModel);
          const elapsedMs = Date.now() - tracker.startedAt;
          const desiredLiveStatus: ThreadStatusKind | undefined =
            pendingSubagents.length > 0
              ? "delegating"
              : binding.currentStatus === "working" || elapsedMs >= LONG_RUN_ICON_DELAY_MS
                ? "working"
                : undefined;
          const statusChanged =
            desiredLiveStatus !== undefined && binding.currentStatus !== desiredLiveStatus;

          if (titleOrModelChanged || statusChanged) {
            await this.syncDiscordThreadName(binding, threadChannel, {
              ...(nextTitle ? { title: nextTitle } : {}),
              ...(nextModel ? { model: nextModel } : {}),
              ...(desiredLiveStatus ? { status: desiredLiveStatus } : {}),
            });
            void this.refreshOpsDashboard();
          }

          // If a previous turn finished and either a queued follow-up turn already started
          // between poll ticks OR the main turn completed while background subagents keep
          // the thread in `waiting`, flush the finished turn's remaining traces and reply
          // immediately so each turn lands separately and in chronological order.
          const waitingOnlyOnSubagents = isWaitingOnlyOnSubagents(readRes);
          const priorAssistantItems = extractPriorRunCompletedAssistantItems(
            readRes,
            binding.lastReadPosition,
          );
          if (priorAssistantItems.length > 0) {
            const priorMaxPos = Math.max(...priorAssistantItems.map((i) => i.position));
            await this.syncThinkingHistory(
              binding,
              threadChannel,
              tracker,
              readRes,
              priorMaxPos,
              readAfter,
            );
            if (tracker.statusMessage) {
              await this.clearStatusMessage(binding, threadChannel, tracker.statusMessage);
              tracker.statusMessage = undefined;
              tracker.lastPreviewHash = undefined;
            }
            if (tracker.userMessage) {
              await tracker.userMessage.reactions.cache
                .get("⏳")
                ?.users.remove(this.client.user?.id)
                .catch(() => undefined);
              await tracker.userMessage.react("✅").catch(() => undefined);
              tracker.userMessage = undefined;
            }
            const remainingPrior = priorAssistantItems.filter((i) => {
              const itemKey = i.raw.itemId ?? i.raw.id;
              if (itemKey && tracker.deliveredAssistantKeys.has(itemKey)) return false;
              if (i.position !== -1 && tracker.deliveredAssistantPositions.has(i.position)) return false;
              return true;
            });
            if (remainingPrior.length > 0) {
              const hadPrecedingTraces =
                tracker.thinkingMessages.size > 0 || tracker.completedTraceKeys.size > 0;
              await this.sendAssistantItemsByRun(binding, threadChannel, remainingPrior, undefined, {
                replyToMessageId: hadPrecedingTraces ? tracker.replyToMessageId : undefined,
                showSeparator: hadPrecedingTraces,
                workedForMs: Date.now() - tracker.startedAt,
              });
              for (const delivered of remainingPrior) {
                const itemKey = delivered.raw.itemId ?? delivered.raw.id;
                if (itemKey) tracker.deliveredAssistantKeys.add(itemKey);
                if (delivered.position !== -1) {
                  tracker.deliveredAssistantPositions.add(delivered.position);
                }
              }
            }
            const nextLastReadPos = waitingOnlyOnSubagents
              ? highestPosition(readRes, priorMaxPos)
              : priorMaxPos;
            await this.store.updateLastReadPosition(binding.discordThreadId, nextLastReadPos);
            tracker.activityCursor = Math.max(tracker.activityCursor ?? -1, nextLastReadPos);
            tracker.startedAt = Date.now();
            if (!waitingOnlyOnSubagents) {
              tracker.announceQueuedUserMessage = true;
            }
            this.queuedFollowUpThreads.delete(binding.t3ThreadId);
          }
        }

        // Always append/update permanent thinking trace messages in chronological order
        if (!tracker.usedPreviewBrowser && hasPreviewBrowserActivity(readRes, readAfter)) {
          tracker.usedPreviewBrowser = true;
        }
        await this.syncThinkingHistory(binding, threadChannel, tracker, readRes, undefined, readAfter);
        await this.syncSecretRequests(binding, threadChannel, readRes);
        const nextSafeCursor = Math.max(
          tracker.activityCursor ?? -1,
          computeSafeActivityCursor(readRes, readAfter, tracker),
        );
        tracker.activityCursor = nextSafeCursor;
        if (nextSafeCursor > binding.lastReadPosition) {
          await this.store.updateLastReadPosition(binding.discordThreadId, nextSafeCursor);
        }

        if (isSettledStatus(latestRunStatus)) {
          await this.closeSecretCards(binding.t3ThreadId);
          // Fetch full message view on settle so final replies aren't truncated at 2500 chars
          const fullMsgRes = await readThreadPagesAfter(this.t3, {
            threadId: binding.t3ThreadId,
            view: "messages",
            afterPosition: binding.lastReadPosition,
            limit: 50,
            environmentId: binding.environmentId,
          }).catch(() => readRes);
          await this.deliverAssistantMessages(binding, threadChannel, fullMsgRes, {
            settledStatus: latestRunStatus ?? "completed",
            errorMessage: latestRun?.error,
          });
          return;
        }

        if (hasPendingInput(readRes, latestRunStatus)) {
          this.pauseActiveTurnTracker(binding.t3ThreadId);
          await this.clearStatusMessage(binding, threadChannel, tracker.statusMessage);
          await this.syncDiscordThreadName(binding, threadChannel, { status: "waiting" });
          const notified = await this.notifyPendingQuestions(binding, threadChannel);
          const notifyUserId = this.resolveNotifyUserId(binding);
          if (!notified) {
            const mentionPrefix = notifyUserId ? `<@${notifyUserId}> ` : "";
            const linkLine = binding.t3ThreadLink ? `\nOpen in T3 Code: ${binding.t3ThreadLink}` : "";
            await threadChannel.send({
              content: `🔐 ${mentionPrefix}**Agent is waiting for approval/input in T3 Code.**${linkLine}`,
              ...(isThreadSilent(binding)
                ? { flags: MessageFlags.SuppressNotifications, ...SILENT_MENTION_GUARD }
                : {}),
            });
          }
          void this.postOpsInboxAlert({
            kind: notified ? "question" : "approval",
            title: notified ? "Agent is waiting for your input" : "Approval required in T3 Code",
            detail: binding.baseTitle ?? threadChannel.name,
            discordThreadId: binding.discordThreadId,
            projectTitle: binding.t3ProjectTitle,
            environmentLabel: binding.environmentLabel ?? localEnvTag(this.config.localEnvLabel),
            mentionUserId: notifyUserId,
          });
          void this.refreshOpsDashboard(true);
          return;
        }

        // Bottom live status bar (subagent progress, tool call, or writing preview + Stop/Inspect buttons)
        let previewBody: string;
        let inspectButtons: InspectSubagentButtonSpec[] | undefined;
        if (pendingSubagents.length > 0) {
          const subPreview = await this.buildSubagentStatusPreview(binding, pendingSubagents);
          previewBody = subPreview.body;
          inspectButtons = subPreview.buttons.length > 0 ? subPreview.buttons : undefined;
        } else {
          previewBody =
            buildBottomStatusPreview(readRes, readAfter) ?? "🟡 **Working…**";
        }
        const browserUrl = tracker.usedPreviewBrowser
          ? buildT3WebThreadUrl(this.config.t3WebUrl, binding.t3ThreadId, binding.environmentId)
          : undefined;
        const previewHash =
          (inspectButtons
            ? `${previewBody}\n__sub:${inspectButtons.map((b) => `${b.ref}:${b.label}`).join(",")}`
            : previewBody) + (browserUrl ? "\n__browser:1" : "");
        if (tracker.lastPreviewHash !== previewHash || !tracker.statusMessage) {
          tracker.lastPreviewHash = previewHash;
          if (tracker.statusMessage) {
            await tracker.statusMessage
              .edit(
                buildStatusContainerPayload({
                  previewBody,
                  isDelegating: pendingSubagents.length > 0 || previewBody.startsWith("🤖"),
                  actionRow: buildStopButtonRow(binding.discordThreadId, inspectButtons, browserUrl),
                  includeFlags: false,
                }) as never,
              )
              .catch(() => undefined);
          } else {
            tracker.statusMessage = await this.createOrReplaceStatusMessage(
              binding,
              threadChannel,
              previewBody,
              inspectButtons,
            );
          }
        }
      } catch (err) {
        this.logger.debug("Active turn poll tick failed", {
          t3ThreadId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  private async syncNewAssistantMessages(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    opts: { settledStatus?: string; errorMessage?: string },
  ): Promise<void> {
    const tracker = this.activeTurns.get(binding.t3ThreadId);
    if (tracker) {
      const readAfter = Math.max(binding.lastReadPosition, tracker.activityCursor ?? -1);
      const activityRes = await readThreadPagesAfter(this.t3, {
        threadId: binding.t3ThreadId,
        view: "activity",
        afterPosition: readAfter,
        limit: 50,
        maxCharsPerItem: 2500,
        environmentId: binding.environmentId,
      }).catch(() => undefined);
      if (activityRes) {
        await this.syncThinkingHistory(binding, threadChannel, tracker, activityRes, undefined, readAfter);
        const nextSafeCursor = Math.max(
          tracker.activityCursor ?? -1,
          computeSafeActivityCursor(activityRes, readAfter, tracker),
        );
        tracker.activityCursor = nextSafeCursor;
        if (nextSafeCursor > binding.lastReadPosition) {
          await this.store.updateLastReadPosition(binding.discordThreadId, nextSafeCursor);
        }
      }
    }
    const readRes = await readThreadPagesAfter(this.t3, {
      threadId: binding.t3ThreadId,
      view: "messages",
      afterPosition: binding.lastReadPosition,
      limit: 50,
      environmentId: binding.environmentId,
    });
    await this.deliverAssistantMessages(binding, threadChannel, readRes, opts);
  }

  private async deliverAssistantMessages(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    readRes: T3ThreadReadResult,
    opts: { settledStatus?: string; errorMessage?: string },
  ): Promise<void> {
    await this.attachLinkedThreads(readRes);
    const tracker = this.stopActiveTurnTracker(binding.t3ThreadId);
    const items = extractAssistantItems(readRes).filter((i) => {
      if (i.position !== -1 && i.position <= binding.lastReadPosition) return false;
      const itemKey = i.raw.itemId ?? i.raw.id;
      if (itemKey && tracker?.deliveredAssistantKeys.has(itemKey)) return false;
      if (i.position !== -1 && tracker?.deliveredAssistantPositions.has(i.position)) return false;
      return true;
    });

    const newMaxPos = highestPosition(readRes, binding.lastReadPosition);
    if (newMaxPos > binding.lastReadPosition) {
      await this.store.updateLastReadPosition(binding.discordThreadId, newMaxPos);
    }

    // Remove temporary "Working..." / "Thinking..." status message (even across bot restarts)
    await this.clearStatusMessage(binding, threadChannel, tracker?.statusMessage);

    // Swap reaction on user's message if tracked
    if (tracker?.userMessage) {
      await tracker.userMessage.reactions.cache
        .get("⏳")
        ?.users.remove(this.client.user?.id)
        .catch(() => undefined);
      const reactionEmoji =
        opts.settledStatus === "failed"
          ? "❌"
          : opts.settledStatus === "interrupted" || opts.settledStatus === "cancelled"
            ? "⛔"
            : "✅";
      await tracker.userMessage.react(reactionEmoji).catch(() => undefined);
    }

    const browserUrl = tracker?.usedPreviewBrowser
      ? buildT3WebThreadUrl(this.config.t3WebUrl, binding.t3ThreadId, binding.environmentId)
      : undefined;
    const actionRow = buildCompletedTurnActionRow(binding.discordThreadId, browserUrl);
    const hadPrecedingTraces = Boolean(
      tracker && (tracker.thinkingMessages.size > 0 || tracker.completedTraceKeys.size > 0),
    );
    if (items.length > 0) {
      await this.sendAssistantItemsByRun(binding, threadChannel, items, [actionRow], {
        replyToMessageId: hadPrecedingTraces ? tracker?.replyToMessageId : undefined,
        showSeparator: hadPrecedingTraces,
        workedForMs: tracker ? Date.now() - tracker.startedAt : undefined,
      });
    } else if (
      opts.settledStatus !== "failed" &&
      opts.settledStatus !== "interrupted" &&
      opts.settledStatus !== "cancelled" &&
      tracker?.lastAssistantMessage
    ) {
      await tracker.lastAssistantMessage
        .edit({ components: [actionRow] })
        .catch(() => undefined);
    }

    const notifyUserId = this.resolveNotifyUserId(binding);
    const silentThread = isThreadSilent(binding);
    if (opts.settledStatus === "failed") {
      const mentionPrefix = notifyUserId ? `<@${notifyUserId}> ` : "";
      let limitInfo = detectUsageLimit(readRes, opts.errorMessage);
      if (limitInfo.resetAtMs === undefined) {
        const activityRes = await this.t3
          .readThread({
            threadId: binding.t3ThreadId,
            view: "activity",
            limit: 20,
            environmentId: binding.environmentId,
          })
          .catch(() => undefined);
        if (activityRes) {
          const fromActivity = detectUsageLimit(activityRes, opts.errorMessage);
          if (fromActivity.isUsageLimit || fromActivity.resetAtMs !== undefined) {
            limitInfo = {
              isUsageLimit: limitInfo.isUsageLimit || fromActivity.isUsageLimit,
              resetAtMs: fromActivity.resetAtMs ?? limitInfo.resetAtMs,
              windowLabel: fromActivity.windowLabel ?? limitInfo.windowLabel,
              detail: fromActivity.detail ?? limitInfo.detail,
            };
          }
        }
      }

      if (limitInfo.isUsageLimit) {
        const hasFutureReset =
          limitInfo.resetAtMs !== undefined && limitInfo.resetAtMs > Date.now();
        if (hasFutureReset && limitInfo.resetAtMs !== undefined) {
          this.detectedLimitResets.set(binding.discordThreadId, {
            resetAtMs: limitInfo.resetAtMs,
            windowLabel: limitInfo.windowLabel,
            detectedAt: Date.now(),
          });
        }
        const windowNote = limitInfo.windowLabel ? ` (${limitInfo.windowLabel})` : "";
        const resetLine =
          hasFutureReset && limitInfo.resetAtMs !== undefined
            ? ` — resets ${formatDiscordTimestamp(limitInfo.resetAtMs, "t")} (${formatDiscordTimestamp(limitInfo.resetAtMs, "R")}).\nClick **Resume at reset** or run \`/resume\` to continue automatically once limits refill.`
            : `${opts.errorMessage ? `: ${opts.errorMessage.slice(0, 300)}` : ""}\nClick **Resume later…** or run \`/resume when:2h\` to schedule an automatic resume.`;
        await threadChannel.send({
          content: `⏳ ${mentionPrefix}**Usage limit reached**${windowNote}${resetLine}`,
          components: [buildUsageLimitActionRow(binding.discordThreadId, hasFutureReset)],
          ...(items.length > 0 || silentThread
            ? { flags: MessageFlags.SuppressNotifications }
            : {}),
          ...(silentThread ? SILENT_MENTION_GUARD : {}),
        });
      } else {
        await threadChannel.send({
          content: `🔴 ${mentionPrefix}**Agent turn failed**${opts.errorMessage ? `: ${opts.errorMessage.slice(0, 300)}` : ""}`,
          components: [actionRow],
          ...(items.length > 0 || silentThread
            ? { flags: MessageFlags.SuppressNotifications }
            : {}),
          ...(silentThread ? SILENT_MENTION_GUARD : {}),
        });
      }
    } else if (opts.settledStatus === "interrupted" || opts.settledStatus === "cancelled") {
      await threadChannel.send({
        content: "⛔ Agent turn stopped.",
        components: [actionRow],
        ...(items.length > 0 || silentThread
          ? { flags: MessageFlags.SuppressNotifications }
          : {}),
        ...(silentThread ? SILENT_MENTION_GUARD : {}),
      });
    }

    const settledKind: ThreadStatusKind =
      opts.settledStatus === "failed"
        ? "failed"
        : opts.settledStatus === "interrupted" || opts.settledStatus === "cancelled"
          ? "stopped"
          : "idle";

    const meta = readThreadMeta(readRes);
    await this.refreshDiscordThreadNameFromT3(
      binding,
      threadChannel,
      meta.title,
      meta.model,
      settledKind,
    );

    const elapsedMs = tracker ? Date.now() - tracker.startedAt : 0;
    if (settledKind === "failed") {
      void this.postOpsInboxAlert({
        kind: "failed",
        title: "Agent turn failed",
        detail: opts.errorMessage ?? binding.baseTitle ?? threadChannel.name,
        discordThreadId: binding.discordThreadId,
        projectTitle: binding.t3ProjectTitle,
        environmentLabel: binding.environmentLabel ?? localEnvTag(this.config.localEnvLabel),
        mentionUserId: notifyUserId,
      });
    } else if (settledKind === "idle" && elapsedMs >= 20_000) {
      const secs = Math.round(elapsedMs / 1000);
      void this.postOpsInboxAlert({
        kind: "completed",
        title: `Turn finished (${secs}s)`,
        detail: binding.baseTitle ?? threadChannel.name,
        discordThreadId: binding.discordThreadId,
        projectTitle: binding.t3ProjectTitle,
        environmentLabel: binding.environmentLabel ?? localEnvTag(this.config.localEnvLabel),
      });
    }
    void this.refreshOpsDashboard(true);

    // If a queued follow-up turn is waiting (or just started during delivery),
    // keep tracking the thread so the queued turn is monitored live instead of
    // waiting for the slow fallback poll.
    if (
      opts.settledStatus !== "failed" &&
      opts.settledStatus !== "interrupted" &&
      opts.settledStatus !== "cancelled" &&
      !this.activeTurns.has(binding.t3ThreadId)
    ) {
      const shouldResume = await this.hasQueuedOrStartedFollowUp(binding, readRes);
      if (shouldResume && !this.activeTurns.has(binding.t3ThreadId)) {
        const lastAssistantPos =
          items.length > 0 ? Math.max(...items.map((i) => i.position)) : -1;
        const alreadyStartedQueuedUser =
          lastAssistantPos !== -1
            ? (readRes.items ?? readRes.messages ?? []).find((item) => {
                const role = String(item.role ?? item.kind ?? item.type ?? "").toLowerCase();
                return (
                  (role === "user" || role === "user_message") &&
                  typeof item.position === "number" &&
                  item.position > lastAssistantPos
                );
              })
            : undefined;
        let announcedNow = false;
        if (alreadyStartedQueuedUser) {
          const queuedText = stripT3McpUserWrapper(
            String(alreadyStartedQueuedUser.text ?? alreadyStartedQueuedUser.content ?? ""),
          );
          if (this.restartedTurn(binding.t3ThreadId, alreadyStartedQueuedUser)) {
            announcedNow = true;
          } else if (queuedText) {
            await threadChannel.send({
              content: formatQueuedTurnStartBanner(queuedText),
              flags: MessageFlags.SuppressNotifications,
              allowedMentions: { parse: [] },
            });
            announcedNow = true;
          }
        }
        const statusMsg = await this.createOrReplaceStatusMessage(
          binding,
          threadChannel,
          "📥 **Starting queued turn…**",
        );
        this.startActiveTurnTracker(binding, threadChannel, undefined, statusMsg, {
          announceQueuedUserMessage: !announcedNow,
        });
      }
    } else {
      this.queuedFollowUpThreads.delete(binding.t3ThreadId);
    }
  }

  private async sendAssistantItemsByRun(
    binding: ThreadBinding,
    threadChannel: ThreadChannel,
    items: Array<{ position: number; text: string; raw: T3ThreadMessageItem }>,
    finalComponents?: ActionRowBuilder<MessageActionRowComponentBuilder>[],
    opts?: { replyToMessageId?: string; showSeparator?: boolean; workedForMs?: number },
  ): Promise<void> {
    const groups = groupAssistantItemsByRun(items);
    const silentThread = isThreadSilent(binding);
    let notified = false;
    let usedFirstGroup = false;
    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      const group = groups[gIdx]!;
      const isLastGroup = gIdx === groups.length - 1;
      const fullTexts = await Promise.all(
        group.map((i) =>
          i.raw.textTruncated
            ? this.t3.readFullItemText(binding.t3ThreadId, i.raw, binding.environmentId)
            : Promise.resolve(i.text),
        ),
      );
      const combined = fullTexts.map((t) => t.trim()).filter(Boolean).join("\n\n");
      if (combined) {
        const isFirst = !usedFirstGroup;
        usedFirstGroup = true;
        await this.sendChunked(
          threadChannel,
          combined,
          isLastGroup ? finalComponents : undefined,
          {
            suppressNotifications: notified || silentThread,
            replyToMessageId: isFirst ? opts?.replyToMessageId : undefined,
            showSeparator: isFirst ? opts?.showSeparator : false,
            workedForMs: isFirst ? opts?.workedForMs : undefined,
          },
        );
        notified = true;
      }
    }
  }

  private async hasQueuedOrStartedFollowUp(
    binding: ThreadBinding,
    readRes: T3ThreadReadResult,
  ): Promise<boolean> {
    const hadLocalQueueHint = this.queuedFollowUpThreads.delete(binding.t3ThreadId);

    const meta = readThreadMeta(readRes);
    if (readRes.thread?.activeRunId || (meta.status && !isSettledStatus(meta.status))) {
      return true;
    }

    const qRes = await this.t3
      .manageQueue({
        threadId: binding.t3ThreadId,
        action: "list",
        environmentId: binding.environmentId,
      })
      .catch(() => undefined);
    const queuedItems = qRes?.items ?? qRes?.runs ?? qRes?.queuedRuns ?? [];
    if (queuedItems.length > 0) {
      return true;
    }

    // If /queue was recently used and the item just left the queue during delivery,
    // re-check thread status once to catch the newly started run.
    if (hadLocalQueueHint) {
      const probe = await this.t3
        .readThread({
          threadId: binding.t3ThreadId,
          view: "messages",
          afterPosition: binding.lastReadPosition,
          limit: 5,
          environmentId: binding.environmentId,
        })
        .catch(() => undefined);
      if (probe) {
        const probeMeta = readThreadMeta(probe);
        if (probe.thread?.activeRunId || (probeMeta.status && !isSettledStatus(probeMeta.status))) {
          return true;
        }
      }
    }

    return false;
  }

  // --- Incoming Discord Message Handler (Natural Replies Inside Mapped Threads) ---

  private async saveDiscordAttachment(
    attachment: IncomingDiscordAttachment,
    bytes: Uint8Array,
  ): Promise<string> {
    const uploadDir = path.join(path.dirname(this.config.statePath), "uploads");
    await fs.mkdir(uploadDir, { recursive: true, mode: 0o700 });
    const rawName = (attachment.name ?? "attachment").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    const dest = path.resolve(uploadDir, `${Date.now()}-${attachment.id.slice(-6)}-${rawName}`);
    await fs.writeFile(dest, bytes, { mode: 0o600 });
    return dest;
  }

  /**
   * Saves attachments where the agent can read them: locally, or copied to the
   * linked machine the thread runs on. Returns the paths on that machine.
   */
  private async downloadDiscordAttachments(
    message: Message,
    attachments?: readonly IncomingDiscordAttachment[],
    target?: { environmentId?: string; environmentLabel?: string },
  ): Promise<string[]> {
    const list = attachments ?? Array.from(message.attachments.values());
    if (list.length === 0) return [];

    const hops = target?.environmentId ? this.remoteHops(target) : undefined;
    if (target?.environmentId && !hops) {
      throw new Error(
        `This thread runs on another machine (${target.environmentLabel ?? "linked environment"}). Add it to REMOTE_FILE_SSH so attachments can be copied there.`,
      );
    }

    const savedPaths: string[] = [];
    for (const att of list) {
      if (att.size > 25 * 1024 * 1024) continue;
      try {
        const res = await fetch(att.url);
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        const saved = await this.saveDiscordAttachment(att, buf);
        savedPaths.push(saved);
        if (hops) {
          // Fails the whole message: a path the agent cannot open is worse than an error.
          savedPaths[savedPaths.length - 1] = await writeRemoteUpload(hops, path.basename(saved), buf);
        }
      } catch (err) {
        if (hops) throw new Error(`Could not copy ${att.name ?? "the attachment"} to the thread's machine.`);
        this.logger.warn("Failed to download Discord attachment", {
          attachmentId: att.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return savedPaths;
  }

  private async prepareVoiceAttachments(
    message: Message,
    attachments: Attachment[] = Array.from(message.attachments.values()),
    isVoiceMessage = message.flags.has(MessageFlags.IsVoiceMessage),
  ): Promise<PreparedVoiceAttachments> {
    const empty: PreparedVoiceAttachments = { transcripts: [], voiceAttachmentIds: new Set() };
    if (attachments.length === 0 || !this.voiceTranscriber.enabled) return empty;

    const candidates = selectVoiceAttachments(attachments, isVoiceMessage);
    if (candidates.length === 0) return empty;

    const transcripts: VoiceTranscriptEntry[] = [];
    const voiceAttachmentIds = new Set<string>();
    for (const att of candidates) {
      if (att.size > 25 * 1024 * 1024) continue;
      try {
        const res = await fetch(att.url);
        if (!res.ok) throw new Error(`Discord CDN HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength === 0) throw new Error("Empty voice attachment");

        const filename = att.name ?? "voice-note.ogg";
        const mimeType =
          (att.contentType ?? "audio/ogg").split(";")[0]!.trim().toLowerCase() || "audio/ogg";
        const result = await this.voiceTranscriber.transcribe({
          bytes: new Uint8Array(buf),
          mimeType,
          filename,
        });
        const text = result.text.trim();
        if (!text) throw new Error("Empty transcription");

        transcripts.push({ text, provider: result.provider, filename });
        voiceAttachmentIds.add(att.id);
        this.logger.info("Transcribed Discord voice note", {
          attachmentId: att.id,
          provider: result.provider,
          chars: text.length,
        });
      } catch (err) {
        this.logger.warn(
          "Failed to transcribe Discord voice note; forwarding audio attachment instead",
          {
            attachmentId: att.id,
            error: err instanceof Error ? err.message : String(err),
          },
        );
      }
    }
    return { transcripts, voiceAttachmentIds };
  }

  private async handleProjectChannelMessage(
    message: Message,
    existingForumThread?: ThreadChannel,
  ): Promise<void> {
    if (message.system) return;
    if (message.type !== MessageType.Default && message.type !== MessageType.Reply) return;

    const projectChannelId = existingForumThread?.parentId ?? message.channel.id;
    const bound = this.store.getChannelProject(projectChannelId);
    if (!bound?.t3ProjectId) return;

    // Avoid posting duplicate pickers if a Forum post already has an active draft
    if (existingForumThread) {
      this.pruneExpiredDrafts();
      for (const existing of this.newThreadDrafts.values()) {
        if (existing.existingDiscordThreadId === existingForumThread.id) {
          return;
        }
      }
    }

    const payload = extractDiscordMessagePayload(message);
    let replyBlock = "";
    let replyAttachments: Attachment[] = [];
    if (message.type === MessageType.Reply && !payload.forwardedText) {
      const referenced = await message.fetchReference().catch(() => undefined);
      if (referenced) {
        const replyCtx = formatDiscordReplyContext(referenced);
        replyBlock = replyCtx.replyBlock;
        if (payload.attachments.length === 0) {
          replyAttachments = replyCtx.attachments;
        }
      }
    }
    const combinedContent = [replyBlock, payload.directContent, payload.forwardedText]
      .filter(Boolean)
      .join("\n\n");
    const attachmentList = [...payload.attachments, ...replyAttachments];
    if (!combinedContent && attachmentList.length === 0) return;

    try {
      const voiceResult = await this.prepareVoiceAttachments(
        message,
        attachmentList,
        payload.isVoiceMessage,
      );
      const forwardedAttachments = attachmentList.filter(
        (att) => !voiceResult.voiceAttachmentIds.has(att.id),
      );
      const expandedText = combinedContent
        ? expandDiscordThreadMentions(combinedContent, (id) => this.store.getThreadByDiscordId(id))
        : "";
      const voiceBlock = formatVoiceTranscriptForAgent(
        voiceResult.transcripts.map((entry) => entry.text),
      );
      const expandedContent = [expandedText, voiceBlock].filter(Boolean).join("\n\n");
      if (!expandedContent && forwardedAttachments.length === 0) return;

      const envChannel = existingForumThread?.parent ?? message.channel;
      const env = await this.resolveEnvironment(bound.environmentId, envChannel as TextChannel);
      if (env.notFound) {
        await message.react("❌").catch(() => undefined);
        await message.reply({
          content: `🔴 Environment \`${env.notFound}\` not found. Run \`/envs\` to check linked environments.`,
        });
        return;
      }

      const attachmentPaths =
        forwardedAttachments.length > 0
          ? await this.downloadDiscordAttachments(message, forwardedAttachments, {
              environmentId: env.environmentId,
              environmentLabel: env.label,
            })
          : [];
      const attachmentBlock =
        attachmentPaths.length > 0
          ? `[Discord attachments saved locally — inspect with file reader:\n${attachmentPaths.map((p) => `- ${p}`).join("\n")}\n]`
          : "";
      const outgoing = [expandedContent, attachmentBlock].filter(Boolean).join("\n\n");
      if (!outgoing) return;

      const [providers, projects] = await Promise.all([
        this.getEnabledProvidersCached(env.environmentId).catch(() => []),
        this.getProjectsCached(env.environmentId).catch(() => []),
      ]);
      const resolvedProject = projects.find((p) => p.id === bound.t3ProjectId);
      const localWorkspaceRoot = !env.environmentId ? resolvedProject?.workspaceRoot : undefined;
      const resolvedCmd = expandedText
        ? resolveSlashCommandShorthand(expandedText, localWorkspaceRoot)
        : undefined;
      const finalOutgoing = resolvedCmd
        ? [resolvedCmd.prompt, voiceBlock, attachmentBlock].filter(Boolean).join("\n\n")
        : outgoing;
      if (resolvedCmd) {
        await message.react("⚡").catch(() => undefined);
      }

      const catalog = buildModelCatalog(providers);
      const userPref = this.store.getUserPreference(message.author.id);
      const initial = resolveInitialSelection({
        catalog,
        userPreference: userPref,
        project: resolvedProject,
      });

      this.pruneExpiredDrafts();
      const draft: NewThreadDraft = {
        id: crypto.randomBytes(6).toString("hex"),
        userId: message.author.id,
        channelId: projectChannelId,
        sourceMessageId: existingForumThread ? undefined : message.id,
        existingDiscordThreadId: existingForumThread?.id,
        environmentId: env.environmentId,
        environmentLabel: env.environmentId ? env.label : undefined,
        projectId: bound.t3ProjectId,
        projectTitle: bound.t3ProjectTitle ?? bound.t3ProjectId,
        prompt: finalOutgoing,
        title: existingForumThread ? existingForumThread.name : undefined,
        providerInstanceId: initial.providerInstanceId,
        model: initial.model,
        effort: initial.effort,
        interactionMode: userPref?.interactionMode ?? "default",
        createdAt: Date.now(),
        catalog,
      };
      this.newThreadDrafts.set(draft.id, draft);

      await message.reply(renderNewThreadPicker(draft, catalog));
    } catch (err) {
      await message.react("❌").catch(() => undefined);
      await message.reply({
        content: `🔴 Failed to prepare T3 Code thread picker: ${sanitizeErrorForDiscord(err)}`,
      });
    }
  }

  private async handleMessageReactionAdd(
    reaction: MessageReaction | PartialMessageReaction,
    user: User | PartialUser,
  ): Promise<void> {
    if (user.bot) return;
    if (reaction.emoji.name !== "🛑") return;

    try {
      const fullReaction = reaction.partial ? await reaction.fetch() : reaction;
      const message = fullReaction.message.partial
        ? await fullReaction.message.fetch()
        : fullReaction.message;

      const access = checkDiscordAccess(this.config, message.guildId, user.id);
      if (!access.allowed) return;
      if (!message.channel.isThread()) return;

      const binding = this.store.getThreadByDiscordId(message.channel.id);
      if (!binding) return;

      await this.t3.interruptThread(
        binding.t3ThreadId,
        "Interrupted via Discord 🛑 reaction",
        binding.environmentId,
      );
      await message.react("⏹️").catch(() => undefined);
      await message.channel
        .send({
          content: "⛔ Stop requested via 🛑 reaction.",
          flags: MessageFlags.SuppressNotifications,
          allowedMentions: { parse: [] },
        })
        .catch(() => undefined);
    } catch (err) {
      this.logger.debug("Failed to handle 🛑 reaction stop", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private startMessageCatchUp(): void {
    this.messageCatchUp = this.messageCatchUp
      .then(() => this.catchUpMissedMessages())
      .catch((err) => {
        this.logger.warn("Could not check for messages sent while offline", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }

  /** Live messages wait for the missed ones, so each thread gets them in the order they were sent. */
  private async receiveLiveMessage(message: Message): Promise<void> {
    if (message.author.bot) return;
    await this.messageCatchUp;
    await this.takeMessage(message);
  }

  private async takeMessage(message: Message): Promise<void> {
    if (!checkDiscordAccess(this.config, message.guildId, message.author.id).allowed) return;
    if (this.takenMessageIds.has(message.id)) return;
    this.takenMessageIds.add(message.id);
    // Recorded before handling: after a crash, losing a message beats acting on it twice.
    await this.store.advanceLastDiscordMessageId(message.id);
    await this.handleMessageCreate(message);
  }

  /** Handles messages the user sent while the bot was offline, oldest first. */
  private async catchUpMissedMessages(): Promise<void> {
    const cursor = this.store.getLastDiscordMessageId();
    if (!cursor) {
      await this.store.advanceLastDiscordMessageId(
        SnowflakeUtil.generate({ timestamp: Date.now() }).toString(),
      );
      return;
    }
    const oldest = SnowflakeUtil.generate({ timestamp: Date.now() - MAX_CATCH_UP_AGE_MS });
    const after = BigInt(cursor) > oldest ? cursor : oldest.toString();

    const guild = await this.client.guilds.fetch(this.config.discordGuildId);
    const channels = await guild.channels.fetch();
    const { threads } = await guild.channels.fetchActiveThreads();
    const candidates = [
      ...[...channels.values()].filter((c) => c?.type === ChannelType.GuildText),
      ...threads.values(),
    ] as Array<TextChannel | ThreadChannel>;

    const missed: Message[] = [];
    for (const channel of candidates) {
      if (!channel.lastMessageId || BigInt(channel.lastMessageId) <= BigInt(after)) continue;
      try {
        let from = after;
        for (;;) {
          const page = [...(await channel.messages.fetch({ after: from, limit: 100 })).values()];
          missed.push(...page);
          if (page.length < 100) break;
          from = page.reduce((max, m) => (BigInt(m.id) > BigInt(max) ? m.id : max), from);
        }
      } catch (err) {
        this.logger.warn("Could not read messages sent while offline", {
          discordChannelId: channel.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const pending = missed
      .filter(
        (m) =>
          !m.author.bot &&
          checkDiscordAccess(this.config, m.guildId, m.author.id).allowed &&
          !this.takenMessageIds.has(m.id) &&
          // The bot reacts to every message it passes on
          !m.reactions.cache.some((reaction) => reaction.me),
      )
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    if (pending.length === 0) return;
    this.logger.info("Handling messages sent while offline", { count: pending.length });
    for (const message of pending) {
      await this.takeMessage(message).catch((err) => {
        this.logger.warn("Could not handle a message sent while offline", {
          messageId: message.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }

  private async handleMessageCreate(message: Message): Promise<void> {
    if (message.author.bot) return;

    const access = checkDiscordAccess(this.config, message.guildId, message.author.id);
    if (!access.allowed) return;

    if (!message.channel.isThread()) {
      if (message.channel.type === ChannelType.GuildText) {
        await this.handleProjectChannelMessage(message);
      }
      return;
    }

    const binding = this.store.getThreadByDiscordId(message.channel.id);
    if (!binding) {
      // If user created a brand-new post directly inside a bound Forum channel, show the model picker!
      if (message.channel.parent?.type === ChannelType.GuildForum) {
        await this.handleProjectChannelMessage(message, message.channel);
      }
      return;
    }

    const payload = extractDiscordMessagePayload(message);
    let replyBlock = "";
    let replyAttachments: Attachment[] = [];
    if (message.type === MessageType.Reply && !payload.forwardedText) {
      const referenced = await message.fetchReference().catch(() => undefined);
      if (referenced) {
        const replyCtx = formatDiscordReplyContext(referenced);
        replyBlock = replyCtx.replyBlock;
        if (payload.attachments.length === 0) {
          replyAttachments = replyCtx.attachments;
        }
      }
    }
    const combinedContent = [replyBlock, payload.directContent, payload.forwardedText]
      .filter(Boolean)
      .join("\n\n");
    const attachmentList = [...payload.attachments, ...replyAttachments];
    if (!combinedContent && attachmentList.length === 0) return;

    try {
      await message.react("⏳").catch(() => undefined);
      const rawExpanded = combinedContent
        ? expandDiscordThreadMentions(combinedContent, (id) => this.store.getThreadByDiscordId(id))
        : "";
      const localWorkspaceRoot = !binding.environmentId
        ? await this.resolveLocalWorkspaceRoot(message.channel, binding)
        : undefined;
      const resolvedCmd = payload.directContent
        ? resolveSlashCommandShorthand(rawExpanded, localWorkspaceRoot)
        : undefined;
      if (resolvedCmd) {
        await message.react("⚡").catch(() => undefined);
      }
      const expandedContent = resolvedCmd ? resolvedCmd.prompt : rawExpanded;

      const voiceResult = await this.prepareVoiceAttachments(
        message,
        attachmentList,
        payload.isVoiceMessage,
      );
      const voiceBlock = formatVoiceTranscriptForAgent(
        voiceResult.transcripts.map((entry) => entry.text),
      );
      if (voiceResult.transcripts.length > 0) {
        await message
          .reply({
            content: formatVoiceTranscriptEcho(
              voiceResult.transcripts.map((entry) => entry.text),
            ),
            allowedMentions: { parse: [] },
          })
          .catch((err) => {
            this.logger.warn("Failed to echo Discord voice transcript", {
              error: err instanceof Error ? err.message : String(err),
            });
          });
      }
      const forwardedAttachments = attachmentList.filter(
        (att) => !voiceResult.voiceAttachmentIds.has(att.id),
      );
      const outgoingText = [expandedContent, voiceBlock].filter(Boolean).join("\n\n");

      // For local threads, try native T3 Code attachment upload first; fall back to local disk download if remote or upload fails.
      let sentViaNativeAttachments = false;
      let outgoing = outgoingText;
      if (
        forwardedAttachments.length > 0 &&
        !binding.environmentId &&
        !this.activePendingQuestions.has(binding.t3ThreadId) &&
        !this.hasOpenSecretCard(binding.t3ThreadId)
      ) {
        sentViaNativeAttachments = await this.trySendDiscordAttachmentsNatively(
          binding.t3ThreadId,
          message,
          outgoingText || undefined,
          forwardedAttachments,
        );
      }

      if (!sentViaNativeAttachments) {
        const attachmentPaths =
          forwardedAttachments.length > 0
            ? await this.downloadDiscordAttachments(message, forwardedAttachments, binding)
            : [];
        const attachmentBlock =
          attachmentPaths.length > 0
            ? `[Discord attachments saved locally — inspect with file reader:\n${attachmentPaths.map((p) => `- ${p}`).join("\n")}\n]`
            : "";
        outgoing = [outgoingText, attachmentBlock].filter(Boolean).join("\n\n");
        if (!outgoing) return;
      }

      // If this thread has an open pending question, submit the user's reply as the answer!
      const activeQuestion = this.activePendingQuestions.get(binding.t3ThreadId);
      let answeredPendingQuestion = false;
      if (activeQuestion && !sentViaNativeAttachments) {
        this.activePendingQuestions.delete(binding.t3ThreadId);
        if (activeQuestion.draftId) {
          this.pendingQuestionDrafts.delete(activeQuestion.draftId);
          void this.store.deletePendingQuestionDraft?.(activeQuestion.draftId)?.catch(() => undefined);
        }
        try {
          await this.t3.respondPendingRequest(
            binding.t3ThreadId,
            activeQuestion.requestId,
            { [activeQuestion.questionId]: outgoing },
            binding.environmentId,
          );
          answeredPendingQuestion = true;
        } catch {
          // Question may have already been answered in T3 Code UI; fall back to normal sendMessage
        }
      }

      const threadChannel = message.channel;
      await this.withThreadLock(binding.t3ThreadId, async () => {
        let wasQueued = false;
        if (!answeredPendingQuestion && !sentViaNativeAttachments) {
          const sent = await this.sendUserMessage({
            threadId: binding.t3ThreadId,
            message: outgoing,
            mode: this.hasOpenSecretCard(binding.t3ThreadId) ? "auto" : "queue",
            environmentId: binding.environmentId,
          });
          wasQueued = sent?.status === "queued" || sent?.delivery === "queued";
          if (wasQueued) {
            this.queuedFollowUpThreads.add(binding.t3ThreadId);
            await message.reactions.cache
              .get("⏳")
              ?.users.remove(this.client.user?.id)
              .catch(() => undefined);
            await message.react("📥").catch(() => undefined);
            await message
              .reply({
                ...this.queuedReply(binding, message.author.id, outgoingText || outgoing, sent.runId),
                allowedMentions: { parse: [] },
              })
              .catch((err) => {
                this.logger.warn("Failed to post queued-turn controls", {
                  error: err instanceof Error ? err.message : String(err),
                });
              });
          }
        }
        await this.markThreadEngaged(binding);
        if (!wasQueued || !this.activeTurns.has(binding.t3ThreadId)) {
          const statusMsg = await this.createOrReplaceStatusMessage(binding, threadChannel);
          this.startActiveTurnTracker(binding, threadChannel, wasQueued ? undefined : message, statusMsg);
        }
      });
    } catch (err) {
      await message.react("❌").catch(() => undefined);
      await message.reply({
        content: `🔴 Failed to send message to T3 Code: ${sanitizeErrorForDiscord(err)}`,
      });
    }
  }

  // --- Autocomplete Handler ---

  private async handleAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
    const access = checkDiscordAccess(this.config, interaction.guildId, interaction.user.id);
    if (!access.allowed) {
      await interaction.respond([]).catch(() => undefined);
      return;
    }

    const focused = interaction.options.getFocused(true);
    const query = String(focused.value ?? "").toLowerCase();

    try {
      if (focused.name === "environment") {
        const { links } = await this.getEnvironmentLinksCached();
        const choices: Array<{ name: string; value: string }> = [
          ...(interaction.commandName === "mcps"
            ? [{ name: "🌐 All Environments (compare)", value: "all" }]
            : []),
          { name: `🏠 ${localEnvLabel(this.config.localEnvLabel)}`, value: "local" },
          ...links.map((l) => ({
            name: `${l.status === "reachable" ? "🟢" : "🔴"} ${l.label} (${l.status})`.slice(0, 100),
            value: l.environmentId,
          })),
        ];
        const matches = choices
          .filter(
            (c) => c.name.toLowerCase().includes(query) || c.value.toLowerCase().includes(query),
          )
          .slice(0, 25);
        await interaction.respond(matches);
        return;
      }

      const explicitEnv = interaction.options.getString("environment");
      const threadBinding = interaction.channel?.isThread()
        ? this.store.getThreadByDiscordId(interaction.channelId)
        : undefined;
      const env =
        !explicitEnv && threadBinding?.environmentId
          ? { environmentId: threadBinding.environmentId, label: threadBinding.environmentLabel ?? threadBinding.environmentId }
          : await this.resolveEnvironment(explicitEnv, interaction.channel);
      const envId = env.environmentId;

      if (focused.name === "project") {
        const projects = await this.getProjectsCached(envId);
        const matches = projects
          .filter((p) => !p.archived)
          .filter(
            (p) =>
              p.title.toLowerCase().includes(query) || p.id.toLowerCase().includes(query),
          )
          .slice(0, 24)
          .map((p) => ({
            name: `${p.title} (${p.id.slice(0, 8)})`.slice(0, 100),
            value: p.id,
          }));
        if (interaction.commandName === "threads" && "all projects".includes(query)) {
          matches.unshift({ name: "All Projects", value: "all" });
        }
        await interaction.respond(matches.slice(0, 25));
        return;
      }

      if (focused.name === "provider") {
        const providers = await this.getEnabledProvidersCached(envId);
        const matches = providers
          .filter(
            (p) =>
              (p.displayName ?? p.providerInstanceId).toLowerCase().includes(query) ||
              p.providerInstanceId.toLowerCase().includes(query),
          )
          .slice(0, 25)
          .map((p) => ({
            name: `${p.displayName ?? p.providerInstanceId} (${p.providerInstanceId})`.slice(0, 100),
            value: p.providerInstanceId,
          }));
        await interaction.respond(matches);
        return;
      }

      if (focused.name === "model") {
        let providers = await this.getEnabledProvidersCached(envId);
        const selectedProvider = interaction.options.getString("provider");

        const collectModels = (provList: T3ProviderCapability[]) => {
          const scoped = selectedProvider
            ? provList.filter((p) => p.providerInstanceId === selectedProvider)
            : provList;
          return scoped.flatMap((p) =>
            (p.models ?? []).map((m) => ({
              providerId: p.providerInstanceId,
              providerName: p.displayName ?? p.providerInstanceId,
              ...m,
            })),
          );
        };

        const allModels = collectModels(providers);
        const seenKeys = new Set(allModels.map((m) => encodeModelKey(m.providerId, m.id)));

        // If user typed a search query and few cached models match, also query T3 Code's full catalog search
        const initialMatches = allModels.filter(
          (m) =>
            m.id.toLowerCase().includes(query) ||
            (m.label ?? "").toLowerCase().includes(query) ||
            m.providerName.toLowerCase().includes(query),
        );
        if (query.length >= 2 && initialMatches.length < 5) {
          const searchedCaps = await this.t3
            .getCapabilities({ environmentId: envId, search: query })
            .catch(() => undefined);
          if (searchedCaps?.providers) {
            const enabledSearched = searchedCaps.providers.filter(
              (p) =>
                (p.models?.length ?? 0) > 0 &&
                !(p.constraints ?? []).some((c) => c.toLowerCase().includes("disabled")),
            );
            for (const m of collectModels(enabledSearched)) {
              const k = encodeModelKey(m.providerId, m.id);
              if (!seenKeys.has(k)) {
                seenKeys.add(k);
                allModels.push(m);
              }
            }
          }
        }

        // Put favorites first
        allModels.sort((a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)));

        const matches = allModels
          .filter(
            (m) =>
              m.id.toLowerCase().includes(query) ||
              (m.label ?? "").toLowerCase().includes(query) ||
              m.providerName.toLowerCase().includes(query),
          )
          .slice(0, 25)
          .map((m) => ({
            name: `${m.favorite ? "⭐ " : ""}${m.label ?? m.id} [${m.providerName}]`.slice(0, 100),
            value: selectedProvider ? m.id : encodeModelKey(m.providerId, m.id).slice(0, 100),
          }));
        await interaction.respond(matches);
        return;
      }

      if (focused.name === "effort") {
        const providers = await this.getEnabledProvidersCached(envId);
        const rawProvider = interaction.options.getString("provider") ?? undefined;
        const rawModel = interaction.options.getString("model") ?? undefined;
        const decoded = rawModel ? decodeModelKey(rawModel) : undefined;
        const selectedProvider = rawProvider ?? decoded?.providerInstanceId;
        const selectedModel = decoded?.modelId;
        const prov = selectedProvider
          ? providers.find((p) => p.providerInstanceId === selectedProvider)
          : selectedModel
            ? providers.find((p) => p.models?.some((m) => m.id === selectedModel))
            : undefined;
        const mod = prov?.models?.find((m) => m.id === selectedModel);
        const effortOpt = mod?.options?.find((o) =>
          (EFFORT_OPTION_KEYS as readonly string[]).includes(o.id),
        );
        const rawValues =
          effortOpt?.values?.map((v) => String(v)) ?? [
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
            "ultrathink",
          ];
        const matches = rawValues
          .filter((v) => v.toLowerCase().includes(query))
          .slice(0, 25)
          .map((v) => ({
            name: `${v}${effortOpt?.default === v ? " (default)" : ""}`,
            value: v,
          }));
        await interaction.respond(matches);
        return;
      }

      if (focused.name === "worktree") {
        // Resolve a reference threadId (either current mapped thread, or most recent thread in the target project)
        let refThreadId = this.store.getThreadByDiscordId(interaction.channelId)?.t3ThreadId;
        if (!refThreadId) {
          const projectInput = interaction.options.getString("project");
          let projectId: string | undefined;
          if (projectInput) {
            const resolved = await this.resolveProject(projectInput, envId);
            projectId = resolved?.id;
          } else {
            const { textChannelId } = this.getChannelContext(interaction.channel);
            const bound = textChannelId ? this.store.getChannelProject(textChannelId) : undefined;
            if (bound?.t3ProjectId && bound.environmentId === envId) {
              projectId = bound.t3ProjectId;
            }
          }
          if (projectId) {
            const threads = await this.t3
              .listThreads({ projectId, limit: 1, environmentId: envId })
              .catch(() => []);
            refThreadId = threads[0]?.threadId;
          }
        }
        if (!refThreadId) {
          await interaction.respond([]);
          return;
        }
        const refs = await this.t3
          .listWorktrees({
            threadId: refThreadId,
            query: query || undefined,
            limit: 25,
            environmentId: envId,
          })
          .catch(() => []);
        const matches = refs
          .filter((r) => !query || r.name.toLowerCase().includes(query))
          .slice(0, 25)
          .map((r) => ({
            name: `${r.current ? "★ " : r.isDefault ? "• " : ""}${r.name}${r.isRemote ? " (remote)" : ""}`.slice(
              0,
              100,
            ),
            value: r.name.slice(0, 100),
          }));
        await interaction.respond(matches);
        return;
      }

      if (focused.name === "task" && interaction.commandName === "schedules") {
        const tasks = await this.t3.listScheduledTasks({ environmentId: envId }).catch(() => []);
        const matches = tasks
          .filter(
            (t) =>
              !query ||
              (t.title ?? "").toLowerCase().includes(query) ||
              t.scheduledTaskId.toLowerCase().includes(query),
          )
          .slice(0, 25)
          .map((t) => ({
            name: `${t.enabled ? "🟢" : "⏸️"} ${t.title ?? t.scheduledTaskId}`.slice(0, 100),
            value: this.encodeThreadIdForDiscord(t.scheduledTaskId),
          }));
        await interaction.respond(matches);
        return;
      }

      if (focused.name === "name" && interaction.commandName === "cmd") {
        const binding = this.store.getThreadByDiscordId(interaction.channelId);
        const workspaceRoot = await this.resolveLocalWorkspaceRoot(interaction.channel, binding);
        const discovered = discoverCustomCommands(workspaceRoot);
        const seen = new Set(discovered.map((c) => c.name));
        const combined: Array<{ name: string; label: string }> = [
          ...discovered.map((c) => ({
            name: c.name,
            label: `${c.scope === "project" ? "⚡" : "🌐"} /${c.name}${c.description ? ` — ${c.description}` : ""}`.slice(
              0,
              100,
            ),
          })),
          ...KNOWN_BUILTIN_SLASH_COMMANDS.filter((b) => !seen.has(b.name)).map((b) => ({
            name: b.name,
            label: `🔹 /${b.name} — ${b.description}`.slice(0, 100),
          })),
        ];

        const matches = combined
          .filter(
            (c) =>
              !query ||
              c.name.toLowerCase().includes(query) ||
              c.label.toLowerCase().includes(query),
          )
          .slice(0, 25)
          .map((c) => ({ name: c.label, value: c.name }));
        await interaction.respond(matches);
        return;
      }

      if (focused.name === "thread_id") {
        const threads = await this.t3.listThreads({
          allProjects: true,
          limit: 25,
          environmentId: envId,
        });
        const matches = threads
          .filter((t) => {
            const title = (t.title ?? "Untitled").toLowerCase();
            return title.includes(query) || t.threadId.toLowerCase().includes(query);
          })
          .slice(0, 25)
          .map((t) => {
            const emoji =
              t.status === "running"
                ? "🟡"
                : t.status === "waiting"
                  ? "🔔"
                  : t.status === "failed"
                    ? "🔴"
                    : "🟢";
            return {
              name: `${emoji} ${t.title ?? "Untitled"} (${t.threadId.slice(0, 8)})`.slice(0, 100),
              value: this.encodeThreadIdForDiscord(t.threadId),
            };
          });
        await interaction.respond(matches);
        return;
      }

      await interaction.respond([]).catch(() => undefined);
    } catch {
      await interaction.respond([]).catch(() => undefined);
    }
  }

  private encodeThreadIdForDiscord(threadId: string): string {
    if (threadId.length <= 100) return threadId;
    const hash = crypto.createHash("sha256").update(threadId).digest("hex").slice(0, 16);
    const ref = `ref:${hash}`;
    this.threadIdRefs.set(ref, threadId);
    if (this.threadIdRefs.size > 500) {
      const oldest = this.threadIdRefs.keys().next().value;
      if (oldest) this.threadIdRefs.delete(oldest);
    }
    return ref;
  }

  private resolveThreadIdFromDiscord(value: string): string {
    return this.threadIdRefs.get(value) ?? value;
  }

  private pruneExpiredDrafts(): void {
    const cutoff = Date.now() - DRAFT_TTL_MS;
    for (const [id, draft] of this.newThreadDrafts.entries()) {
      if (draft.createdAt < cutoff) {
        this.newThreadDrafts.delete(id);
      }
    }
    for (const [id, draft] of this.modelSwitchDrafts.entries()) {
      if (draft.createdAt < cutoff) {
        this.modelSwitchDrafts.delete(id);
      }
    }
    for (const [id, draft] of this.pendingQuestionDrafts.entries()) {
      if (draft.createdAt < cutoff * 4) {
        this.pendingQuestionDrafts.delete(id);
      }
    }
    for (const [id, card] of this.secretCards.entries()) {
      if (card.createdAt < Date.now() - 24 * 60 * 60_000) this.secretCards.delete(id);
    }
    for (const [id, draft] of this.queueActionDrafts.entries()) {
      // Queued turns can wait behind a long run, so keep their buttons for a day.
      if (draft.createdAt < Date.now() - 24 * 60 * 60_000) {
        this.queueActionDrafts.delete(id);
      }
    }
    for (const [id, draft] of this.prMergeDrafts.entries()) {
      if (draft.createdAt < cutoff) this.prMergeDrafts.delete(id);
    }
    for (const [id, draft] of this.scheduleActionDrafts.entries()) {
      if (draft.createdAt < cutoff) {
        this.scheduleActionDrafts.delete(id);
      }
    }
  }

  private getOwnedDraft(draftId: string, userId: string): NewThreadDraft | undefined {
    this.pruneExpiredDrafts();
    const draft = this.newThreadDrafts.get(draftId);
    if (!draft || draft.userId !== userId) return undefined;
    return draft;
  }

  private async handleSelectMenu(interaction: StringSelectMenuInteraction): Promise<void> {
    const access = checkDiscordAccess(this.config, interaction.guildId, interaction.user.id);
    if (!access.allowed) {
      await interaction.reply({
        content: "⛔ You are not authorized to use this T3 Code bot.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.provider)) {
      const draftId = interaction.customId.slice(PICKER_CUSTOM_ID_PREFIX.provider.length);
      const draft = this.getOwnedDraft(draftId, interaction.user.id);
      if (!draft) {
        await interaction.update({
          content: "⏱️ This new-thread picker expired. Run `/new` again.",
          components: [],
        });
        return;
      }
      const chosenProvider = interaction.values[0];
      if (!chosenProvider) {
        await interaction.deferUpdate();
        return;
      }
      await interaction.deferUpdate();
      draft.providerFilter = chosenProvider === PROVIDER_FILTER_ALL ? undefined : chosenProvider;
      const catalog = await this.catalogForDraft(draft);
      if (draft.providerFilter && draft.providerInstanceId !== draft.providerFilter) {
        const firstForProvider = catalog.find(
          (m) => m.providerInstanceId === draft.providerFilter,
        );
        if (firstForProvider) {
          draft.providerInstanceId = firstForProvider.providerInstanceId;
          draft.model = firstForProvider.modelId;
          draft.effort = pickEffortForEntry(firstForProvider, draft.effort);
          draft.extraOptions = sanitizeExtraOptionsForEntry(firstForProvider, draft.extraOptions);
        }
      }
      await interaction.editReply(renderNewThreadPicker(draft, catalog));
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.model)) {
      const draftId = interaction.customId.slice(PICKER_CUSTOM_ID_PREFIX.model.length);
      const draft = this.getOwnedDraft(draftId, interaction.user.id);
      if (!draft) {
        await interaction.update({
          content: "⏱️ This new-thread picker expired. Run `/new` again.",
          components: [],
        });
        return;
      }
      const chosenRaw = interaction.values[0];
      if (!chosenRaw) {
        await interaction.deferUpdate();
        return;
      }
      await interaction.deferUpdate();
      const decoded = decodeModelKey(chosenRaw);
      const catalog = await this.catalogForDraft(draft);
      const entry = findCatalogEntry(catalog, decoded.providerInstanceId, decoded.modelId);
      if (entry) {
        draft.providerInstanceId = entry.providerInstanceId;
        draft.model = entry.modelId;
        draft.effort = pickEffortForEntry(entry, draft.effort);
        draft.extraOptions = sanitizeExtraOptionsForEntry(entry, draft.extraOptions);
      }
      await interaction.editReply(renderNewThreadPicker(draft, catalog));
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.effort)) {
      const draftId = interaction.customId.slice(PICKER_CUSTOM_ID_PREFIX.effort.length);
      const draft = this.getOwnedDraft(draftId, interaction.user.id);
      if (!draft) {
        await interaction.update({
          content: "⏱️ This new-thread picker expired. Run `/new` again.",
          components: [],
        });
        return;
      }
      const chosenEffort = interaction.values[0];
      if (!chosenEffort) {
        await interaction.deferUpdate();
        return;
      }
      await interaction.deferUpdate();
      draft.effort = chosenEffort;
      const catalog = await this.catalogForDraft(draft);
      await interaction.editReply(renderNewThreadPicker(draft, catalog));
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.switchProvider)) {
      const draftId = interaction.customId.slice(PICKER_CUSTOM_ID_PREFIX.switchProvider.length);
      this.pruneExpiredDrafts();
      const draft = this.modelSwitchDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id) {
        await interaction.update({
          content: "⏱️ This model switcher expired. Run `/models` again.",
          components: [],
        });
        return;
      }
      const chosenProvider = interaction.values[0];
      if (!chosenProvider) {
        await interaction.deferUpdate();
        return;
      }
      await interaction.deferUpdate();
      draft.providerFilter = chosenProvider === PROVIDER_FILTER_ALL ? undefined : chosenProvider;
      const catalog = await this.catalogForDraft(draft);
      if (draft.providerFilter && draft.providerInstanceId !== draft.providerFilter) {
        const firstForProvider = catalog.find(
          (m) => m.providerInstanceId === draft.providerFilter,
        );
        if (firstForProvider) {
          draft.providerInstanceId = firstForProvider.providerInstanceId;
          draft.model = firstForProvider.modelId;
          draft.effort = pickEffortForEntry(firstForProvider, draft.effort);
          draft.extraOptions = sanitizeExtraOptionsForEntry(firstForProvider, draft.extraOptions);
        }
      }
      await interaction.editReply(renderModelSwitcher(draft, catalog));
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.switchModel)) {
      const draftId = interaction.customId.slice(PICKER_CUSTOM_ID_PREFIX.switchModel.length);
      this.pruneExpiredDrafts();
      const draft = this.modelSwitchDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id) {
        await interaction.update({
          content: "⏱️ This model switcher expired. Run `/models` again.",
          components: [],
        });
        return;
      }
      const chosenRaw = interaction.values[0];
      if (!chosenRaw) {
        await interaction.deferUpdate();
        return;
      }
      await interaction.deferUpdate();
      const decoded = decodeModelKey(chosenRaw);
      const catalog = await this.catalogForDraft(draft);
      const entry = findCatalogEntry(catalog, decoded.providerInstanceId, decoded.modelId);
      if (entry) {
        draft.providerInstanceId = entry.providerInstanceId;
        draft.model = entry.modelId;
        draft.effort = pickEffortForEntry(entry, draft.effort);
        draft.extraOptions = sanitizeExtraOptionsForEntry(entry, draft.extraOptions);
      }
      await interaction.editReply(renderModelSwitcher(draft, catalog));
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.switchEffort)) {
      const draftId = interaction.customId.slice(PICKER_CUSTOM_ID_PREFIX.switchEffort.length);
      this.pruneExpiredDrafts();
      const draft = this.modelSwitchDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id) {
        await interaction.update({
          content: "⏱️ This model switcher expired. Run `/models` again.",
          components: [],
        });
        return;
      }
      const chosenEffort = interaction.values[0];
      if (!chosenEffort) {
        await interaction.deferUpdate();
        return;
      }
      await interaction.deferUpdate();
      draft.effort = chosenEffort;
      const catalog = await this.catalogForDraft(draft);
      await interaction.editReply(renderModelSwitcher(draft, catalog));
      return;
    }

    if (
      interaction.customId !== "t3_attach_thread" &&
      !interaction.customId.startsWith("t3_attach_thread:")
    ) {
      return;
    }
    const rawThreadId = interaction.values[0];
    if (!rawThreadId) return;
    const threadId = this.resolveThreadIdFromDiscord(rawThreadId);
    const customEnvId = interaction.customId.startsWith("t3_attach_thread:")
      ? interaction.customId.slice("t3_attach_thread:".length) || undefined
      : undefined;

    await interaction.deferReply();
    try {
      const channel = interaction.channel;
      if (!isProjectChannel(channel)) {
        await interaction.editReply("Use this dropdown from a server text or forum channel.");
        return;
      }
      const env = await this.resolveEnvironment(customEnvId, channel);
      const replyText = await this.attachThreadToChannel(
        channel,
        threadId,
        interaction.user.id,
        env.environmentId,
        env.environmentId ? env.label : undefined,
      );
      await interaction.editReply(replyText);
    } catch (err) {
      await interaction.editReply(`🔴 Error: ${sanitizeErrorForDiscord(err)}`);
    }
  }

  private async handleButton(interaction: ButtonInteraction): Promise<void> {
    const access = checkDiscordAccess(this.config, interaction.guildId, interaction.user.id);
    if (!access.allowed) {
      await interaction.reply({
        content: "⛔ You are not authorized to use this T3 Code bot.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const { customId } = interaction;

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.stopTurn)) {
      const discordThreadId = customId.slice(PICKER_CUSTOM_ID_PREFIX.stopTurn.length);
      const binding = this.store.getThreadByDiscordId(discordThreadId);
      if (!binding) {
        await interaction.update({ content: "⛔ Thread is no longer active.", components: [] });
        return;
      }
      await interaction.deferUpdate();
      try {
        await this.t3.interruptThread(
          binding.t3ThreadId,
          "Stopped via Discord Stop button",
          binding.environmentId,
        );
        const tracker = this.stopActiveTurnTracker(binding.t3ThreadId);
        if (interaction.channel?.isThread()) {
          await this.clearStatusMessage(binding, interaction.channel, tracker?.statusMessage);
          await this.syncDiscordThreadName(binding, interaction.channel, { status: "stopped" });
          await interaction.channel.send({
            content: "⛔ Stopped active turn.",
            ...(isThreadSilent(binding)
              ? { flags: MessageFlags.SuppressNotifications, ...SILENT_MENTION_GUARD }
              : {}),
          });
        }
        void this.refreshOpsDashboard(true);
      } catch (err) {
        await interaction
          .followUp({
            content: `🔴 Failed to stop turn: ${sanitizeErrorForDiscord(err)}`,
            flags: MessageFlags.Ephemeral,
          })
          .catch(() => undefined);
      }
      return;
    }

    if (customId === PICKER_CUSTOM_ID_PREFIX.dashboardRefresh) {
      await interaction.deferUpdate();
      await this.refreshOpsDashboard(true);
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.threadDone)) {
      const discordThreadId = customId.slice(PICKER_CUSTOM_ID_PREFIX.threadDone.length);
      const binding = this.store.getThreadByDiscordId(discordThreadId);
      if (!binding) {
        await interaction.reply({
          content: "This thread is no longer mapped to T3 Code.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.deferUpdate();
      try {
        const tracker = this.stopActiveTurnTracker(binding.t3ThreadId);
        const threadChannel = interaction.channel?.isThread()
          ? interaction.channel
          : await this.getDiscordThreadChannel(binding.discordThreadId);
        if (threadChannel) {
          await this.clearStatusMessage(binding, threadChannel, tracker?.statusMessage);
          await this.syncDiscordThreadName(binding, threadChannel, { status: "idle" });
        }
        await this.t3.organizeThread({
          threadId: binding.t3ThreadId,
          action: "settle",
          environmentId: binding.environmentId,
        });
        if (threadChannel) {
          await threadChannel
            .send({
              content: `-# ✅ Settled T3 Code thread \`${binding.t3ThreadId}\` and archived this Discord thread.`,
              flags: MessageFlags.SuppressNotifications,
            })
            .catch(() => undefined);
          await threadChannel.setArchived(true, "Settled via Done button").catch(() => undefined);
        }
        void this.refreshOpsDashboard(true);
      } catch (err) {
        await interaction
          .followUp({
            content: `🔴 Failed to settle thread: ${sanitizeErrorForDiscord(err)}`,
            flags: MessageFlags.Ephemeral,
          })
          .catch(() => undefined);
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.threadModels)) {
      const discordThreadId = customId.slice(PICKER_CUSTOM_ID_PREFIX.threadModels.length);
      const binding = this.store.getThreadByDiscordId(discordThreadId);
      if (!binding) {
        await interaction.reply({
          content: "This thread is no longer mapped to T3 Code.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const [providers, configRes] = await Promise.all([
          this.getEnabledProvidersCached(binding.environmentId),
          this.t3
            .configureThread({ threadId: binding.t3ThreadId, environmentId: binding.environmentId })
            .catch(() => ({})),
        ]);
        const catalog = buildModelCatalog(providers);
        const currentCfg = extractModelAndEffortFromConfig(configRes);
        const currentInstanceId = (
          configRes as { modelSelection?: { instanceId?: string } }
        ).modelSelection?.instanceId;
        const initial = resolveInitialSelection({
          catalog,
          explicitProvider: currentInstanceId,
          explicitModel: currentCfg.model ?? binding.currentModel,
          explicitEffort: currentCfg.effort ?? binding.currentEffort,
        });
        this.pruneExpiredDrafts();
        const draft: ModelSwitchDraft = {
          id: crypto.randomBytes(6).toString("hex"),
          userId: interaction.user.id,
          discordThreadId: binding.discordThreadId,
          t3ThreadId: binding.t3ThreadId,
          environmentId: binding.environmentId,
          environmentLabel: binding.environmentLabel,
          providerInstanceId: initial.providerInstanceId,
          model: initial.model,
          effort: initial.effort,
          createdAt: Date.now(),
          catalog,
        };
        this.modelSwitchDrafts.set(draft.id, draft);
        await interaction.editReply(renderModelSwitcher(draft, catalog));
      } catch (err) {
        await interaction.editReply(`🔴 Failed to load models: ${sanitizeErrorForDiscord(err)}`);
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.threadQueue)) {
      const discordThreadId = customId.slice(PICKER_CUSTOM_ID_PREFIX.threadQueue.length);
      const binding = this.store.getThreadByDiscordId(discordThreadId);
      if (!binding) {
        await interaction.reply({
          content: "This thread is no longer mapped to T3 Code.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.showModal(buildQuickQueueModal(binding.discordThreadId));
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.threadResume)) {
      const discordThreadId = customId.slice(PICKER_CUSTOM_ID_PREFIX.threadResume.length);
      const binding = this.store.getThreadByDiscordId(discordThreadId);
      if (!binding) {
        await interaction.reply({
          content: "This thread is no longer mapped to T3 Code.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const cached = this.detectedLimitResets.get(discordThreadId);
      if (cached && cached.resetAtMs > Date.now()) {
        await interaction.deferReply();
        const runAtMs = cached.resetAtMs + DEFAULT_RESUME_BUFFER_MS;
        await this.store.setScheduledResume({
          discordThreadId: binding.discordThreadId,
          t3ThreadId: binding.t3ThreadId,
          environmentId: binding.environmentId,
          runAt: new Date(runAtMs).toISOString(),
          prompt: DEFAULT_AUTO_RESUME_PROMPT,
          requestedByUserId: interaction.user.id,
          reason: cached.windowLabel ? `${cached.windowLabel} reset` : "usage limit reset",
        });
        await interaction.editReply({
          content: `⏰ **Auto-resume scheduled** for ${formatDiscordTimestamp(runAtMs, "t")} (${formatDiscordTimestamp(runAtMs, "R")})${cached.windowLabel ? ` (${cached.windowLabel} + 1m buffer)` : ""}.\nI'll prompt the agent to check the state of the work (including any stopped subagents) and continue.`,
          components: [buildScheduledResumeCancelRow(binding.discordThreadId)],
        });
        return;
      }
      // No cached future reset (e.g. bot restarted or limit had no timestamp): open modal
      await interaction.showModal(buildResumeLaterModal(binding.discordThreadId));
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.threadResumeCancel)) {
      const discordThreadId = customId.slice(PICKER_CUSTOM_ID_PREFIX.threadResumeCancel.length);
      const removed = await this.store.deleteScheduledResume(discordThreadId);
      if (!removed) {
        await interaction.reply({
          content: "No auto-resume is currently scheduled for this thread.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.update({
        content: "✖️ **Cancelled scheduled auto-resume** for this thread.",
        components: [],
      });
      return;
    }

    if (
      customId.startsWith(PICKER_CUSTOM_ID_PREFIX.secretEnter) ||
      customId.startsWith(PICKER_CUSTOM_ID_PREFIX.secretDecline)
    ) {
      const declining = customId.startsWith(PICKER_CUSTOM_ID_PREFIX.secretDecline);
      const card = this.getOpenSecretCard(customId.slice(customId.indexOf(":") + 1));
      const binding = card && this.store.getThreadByDiscordId(card.discordThreadId);
      if (!card || !binding) {
        await interaction.reply({
          content: "⏱️ This request is no longer open. Use `/secret` to send one anyway.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (!declining) {
        await interaction.showModal(buildSecretRequestModal(card.id, card.request));
        return;
      }
      card.busy = true;
      try {
        await interaction.deferUpdate();
        await this.sendSecretReply(binding, formatSecretDecline(card.request.label));
        await this.finishSecretCard(card, "declined");
      } catch (err) {
        card.busy = false;
        await interaction.followUp({
          content: `🔴 Could not decline: ${sanitizeErrorForDiscord(err)}`,
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.inspectSubagent)) {
      const ref = customId.slice(PICKER_CUSTOM_ID_PREFIX.inspectSubagent.length);
      const entry = this.subagentInspectRefs.get(ref);
      if (!entry) {
        await interaction.reply({
          content: "⏱️ This subagent inspect button expired. Check T3 Code directly.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        let parentChannel: ProjectChannel | null = null;
        if (interaction.channel?.isThread() && isProjectChannel(interaction.channel.parent)) {
          parentChannel = interaction.channel.parent;
        } else {
          const fetched = await this.client.channels
            .fetch(entry.parentDiscordChannelId)
            .catch(() => null);
          if (isProjectChannel(fetched)) {
            parentChannel = fetched;
          }
        }
        if (!parentChannel) {
          await interaction.editReply("❌ Could not find the parent channel to open this subagent.");
          return;
        }
        const summary = await this.attachThreadToChannel(
          parentChannel,
          entry.childThreadId,
          interaction.user.id,
          entry.environmentId,
          entry.environmentLabel,
          {
            isSubagent: true,
            parentDiscordThreadId: entry.parentDiscordThreadId,
            taskDescription: entry.taskDescription,
          },
        );
        await interaction.editReply(summary);
      } catch (err) {
        await interaction.editReply(
          `🔴 Failed to inspect subagent: ${sanitizeErrorForDiscord(err)}`,
        );
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.switchOption)) {
      const payload = customId.slice(PICKER_CUSTOM_ID_PREFIX.switchOption.length);
      const colonIdx = payload.indexOf(":");
      const draftId = colonIdx === -1 ? payload : payload.slice(0, colonIdx);
      const optionId = colonIdx === -1 ? "" : payload.slice(colonIdx + 1);
      this.pruneExpiredDrafts();
      const draft = this.modelSwitchDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id || !optionId) {
        await interaction.update({
          content: "⏱️ This model switcher expired. Run `/models` again.",
          components: [],
        });
        return;
      }
      await interaction.deferUpdate();
      const catalog = await this.catalogForDraft(draft);
      const entry = findCatalogEntry(catalog, draft.providerInstanceId, draft.model);
      draft.extraOptions = cycleExtraOptionValue(entry, optionId, draft.extraOptions);
      await interaction.editReply(renderModelSwitcher(draft, catalog));
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.switchRefresh)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.switchRefresh.length);
      this.pruneExpiredDrafts();
      const draft = this.modelSwitchDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id) {
        await interaction.update({
          content: "⏱️ This model switcher expired. Run `/models` again.",
          components: [],
        });
        return;
      }
      await interaction.deferUpdate();
      const catalog = await this.catalogForDraft(draft, { refresh: true });
      await interaction.editReply(renderModelSwitcher(draft, catalog));
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.switchCancel)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.switchCancel.length);
      this.modelSwitchDrafts.delete(draftId);
      await interaction.update({ content: "✖️ Cancelled model switch.", components: [] });
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.switchApply)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.switchApply.length);
      this.pruneExpiredDrafts();
      const draft = this.modelSwitchDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id || !draft.providerInstanceId || !draft.model) {
        await interaction.update({
          content: "⏱️ This model switcher expired. Run `/models` again.",
          components: [],
        });
        return;
      }
      this.modelSwitchDrafts.delete(draftId);
      await interaction.deferUpdate();
      try {
        const modelOptions = await this.resolveModelOptions(
          draft.providerInstanceId,
          draft.model,
          draft.effort,
          draft.environmentId,
          draft.extraOptions,
        );
        await this.t3.configureThread({
          threadId: draft.t3ThreadId,
          providerInstanceId: draft.providerInstanceId,
          model: draft.model,
          modelOptions,
          environmentId: draft.environmentId,
        });
        await this.store.setUserPreference(interaction.user.id, {
          providerInstanceId: draft.providerInstanceId,
          model: draft.model,
          effort: draft.effort,
        });
        const binding = this.store.getThreadByDiscordId(draft.discordThreadId);
        if (binding && interaction.channel?.isThread()) {
          await this.syncDiscordThreadName(binding, interaction.channel, {
            model: draft.model,
            effort: draft.effort ?? "",
          });
        }
        await interaction.editReply({
          content: `✅ Updated thread to \`${draft.providerInstanceId}/${draft.model}\`${draft.effort ? ` (effort: \`${draft.effort}\`)` : ""}.`,
          components: [],
        });
      } catch (err) {
        await interaction.editReply({
          content: `🔴 Error: ${sanitizeErrorForDiscord(err)}`,
          components: [],
        });
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.queueSteer)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.queueSteer.length);
      this.pruneExpiredDrafts();
      const draft = this.queueActionDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id) {
        await interaction.update({
          content: "⏱️ This queue view expired. Run `/queue` again.",
          components: [],
        });
        return;
      }
      this.queueActionDrafts.delete(draftId);
      await interaction.deferUpdate();
      try {
        const readRes = await this.t3
          .readThread({
            threadId: draft.t3ThreadId,
            view: "messages",
            limit: 1,
            environmentId: draft.environmentId,
          })
          .catch(() => undefined);
        const targetRunId =
          readRes?.thread?.activeRunId ?? latestThreadRun(readRes ?? {})?.runId;
        if (!targetRunId) {
          await interaction.editReply({
            content: "ℹ️ No active turn to steer right now — the queued message may already be starting.",
            components: [],
          });
          return;
        }
        await this.t3.manageQueue({
          threadId: draft.t3ThreadId,
          action: "promote_to_steer",
          queuedRunId: draft.queuedRunId,
          targetRunId,
          environmentId: draft.environmentId,
        });
        const binding = this.store.getThreadByDiscordId(draft.discordThreadId);
        if (binding) {
          await this.markThreadEngaged(binding);
        }
        await interaction.editReply({
          content: `🚀 Promoted queued message to steer the active turn:\n> ${draft.preview}`,
          components: [],
        });
      } catch (err) {
        await interaction.editReply({
          content: `🔴 Failed to promote queued message: ${sanitizeErrorForDiscord(err)}`,
          components: [],
        });
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.update)) {
      await this.handleUpdateButton(interaction);
      return;
    }

    if (
      customId.startsWith(PICKER_CUSTOM_ID_PREFIX.prMerge) ||
      customId.startsWith(PICKER_CUSTOM_ID_PREFIX.prMergeCancel)
    ) {
      await this.handleMergeButton(interaction);
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.queueCancel)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.queueCancel.length);
      this.pruneExpiredDrafts();
      const draft = this.queueActionDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id) {
        await interaction.update({
          content: "⏱️ This queue view expired. Run `/queue` again.",
          components: [],
        });
        return;
      }
      this.queueActionDrafts.delete(draftId);
      await interaction.deferUpdate();
      try {
        await this.t3.manageQueue({
          threadId: draft.t3ThreadId,
          action: "cancel",
          queuedRunId: draft.queuedRunId,
          environmentId: draft.environmentId,
        });
        await interaction.editReply({
          content: `✖️ Cancelled queued message:\n> ${draft.preview}`,
          components: [],
        });
      } catch (err) {
        await interaction.editReply({
          content: `🔴 Failed to cancel queued message: ${sanitizeErrorForDiscord(err)}`,
          components: [],
        });
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.scheduleRun)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.scheduleRun.length);
      this.pruneExpiredDrafts();
      const draft = this.scheduleActionDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id) {
        await interaction.update({
          content: "⏱️ This schedules view expired. Run `/schedules list` again.",
          components: [],
        });
        return;
      }
      await interaction.deferUpdate();
      try {
        const res = await this.t3.runScheduledTaskNow(draft.scheduledTaskId, draft.environmentId);
        const startedThreadId = res.threadId ?? res.thread?.threadId ?? res.thread?.id;
        const envNote = draft.environmentLabel ? ` on **${draft.environmentLabel}**` : "";
        await interaction.followUp({
          content: startedThreadId
            ? `▶️ Triggered **${draft.title}**${envNote} → thread \`${startedThreadId}\`.`
            : `▶️ Triggered **${draft.title}**${envNote}.`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (err) {
        await interaction.followUp({
          content: `🔴 Failed to run **${draft.title}**: ${sanitizeErrorForDiscord(err)}`,
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.scheduleToggle)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.scheduleToggle.length);
      this.pruneExpiredDrafts();
      const draft = this.scheduleActionDrafts.get(draftId);
      if (!draft || draft.userId !== interaction.user.id) {
        await interaction.update({
          content: "⏱️ This schedules view expired. Run `/schedules list` again.",
          components: [],
        });
        return;
      }
      const nextEnabled = !draft.enabled;
      await interaction.deferUpdate();
      try {
        await this.t3.toggleScheduledTask({
          scheduledTaskId: draft.scheduledTaskId,
          enabled: nextEnabled,
          environmentId: draft.environmentId,
        });
        draft.enabled = nextEnabled;
        const envNote = draft.environmentLabel ? ` on **${draft.environmentLabel}**` : "";
        await interaction.followUp({
          content: `${nextEnabled ? "🔁 Resumed" : "⏸️ Paused"} **${draft.title}**${envNote}.`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (err) {
        await interaction.followUp({
          content: `🔴 Failed to update **${draft.title}**: ${sanitizeErrorForDiscord(err)}`,
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.questionAnswer)) {
      const payload = customId.slice(PICKER_CUSTOM_ID_PREFIX.questionAnswer.length);
      const [draftId, idxRaw] = payload.split(":");
      const optIdx = Number(idxRaw);
      const qDraft = draftId ? this.pendingQuestionDrafts.get(draftId) : undefined;
      const chosenOpt =
        qDraft && Number.isInteger(optIdx) ? qDraft.options[optIdx] : undefined;
      if (!qDraft || !chosenOpt) {
        await interaction.update({
          content: "⏱️ This question prompt expired. Use `/answer response:<...>` instead.",
          components: [],
        });
        return;
      }
      this.pendingQuestionDrafts.delete(qDraft.id);
      void this.store.deletePendingQuestionDraft?.(qDraft.id)?.catch(() => undefined);
      this.activePendingQuestions.delete(qDraft.t3ThreadId);
      await interaction.deferUpdate();
      try {
        await this.t3.respondPendingRequest(
          qDraft.t3ThreadId,
          qDraft.requestId,
          { [qDraft.questionId]: chosenOpt.value },
          qDraft.environmentId,
        );
        await interaction.editReply({
          content: `${interaction.message.content}\n\n✅ **Answered:** ${chosenOpt.label}`,
          components: [],
        });
        const binding = this.store.getThreadByDiscordId(qDraft.discordThreadId);
        if (binding) {
          await this.markThreadEngaged(binding);
        }
        if (binding && interaction.channel?.isThread()) {
          const statusMsg = await this.createOrReplaceStatusMessage(binding, interaction.channel);
          this.startActiveTurnTracker(binding, interaction.channel, undefined, statusMsg);
        }
      } catch (err) {
        await interaction.followUp({
          content: `🔴 Failed to submit answer: ${sanitizeErrorForDiscord(err)}`,
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.mode)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.mode.length);
      const draft = this.getOwnedDraft(draftId, interaction.user.id);
      if (!draft) {
        await interaction.update({
          content: "⏱️ This new-thread picker expired. Run `/new` again.",
          components: [],
        });
        return;
      }
      await interaction.deferUpdate();
      draft.interactionMode = draft.interactionMode === "plan" ? "default" : "plan";
      const catalog = await this.catalogForDraft(draft);
      await interaction.editReply(renderNewThreadPicker(draft, catalog));
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.option)) {
      const payload = customId.slice(PICKER_CUSTOM_ID_PREFIX.option.length);
      const colonIdx = payload.indexOf(":");
      const draftId = colonIdx === -1 ? payload : payload.slice(0, colonIdx);
      const optionId = colonIdx === -1 ? "" : payload.slice(colonIdx + 1);
      const draft = this.getOwnedDraft(draftId, interaction.user.id);
      if (!draft || !optionId) {
        await interaction.update({
          content: "⏱️ This new-thread picker expired. Run `/new` again.",
          components: [],
        });
        return;
      }
      await interaction.deferUpdate();
      const catalog = await this.catalogForDraft(draft);
      const entry = findCatalogEntry(catalog, draft.providerInstanceId, draft.model);
      draft.extraOptions = cycleExtraOptionValue(entry, optionId, draft.extraOptions);
      await interaction.editReply(renderNewThreadPicker(draft, catalog));
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.refresh)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.refresh.length);
      const draft = this.getOwnedDraft(draftId, interaction.user.id);
      if (!draft) {
        await interaction.update({
          content: "⏱️ This new-thread picker expired. Run `/new` again.",
          components: [],
        });
        return;
      }
      await interaction.deferUpdate();
      const catalog = await this.catalogForDraft(draft, { refresh: true });
      await interaction.editReply(renderNewThreadPicker(draft, catalog));
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.cancel)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.cancel.length);
      const draft = this.newThreadDrafts.get(draftId);
      this.newThreadDrafts.delete(draftId);
      if (draft?.sourceMessageId || draft?.existingDiscordThreadId) {
        await interaction.deferUpdate();
        await interaction.message.delete().catch(() => undefined);
      } else {
        await interaction.update({
          content: "✖️ Cancelled new thread.",
          components: [],
        });
      }
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.modal)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.modal.length);
      const draft = this.getOwnedDraft(draftId, interaction.user.id);
      if (!draft) {
        await interaction.update({
          content: "⏱️ This new-thread picker expired. Run `/new` again.",
          components: [],
        });
        return;
      }
      await interaction.showModal(buildNewThreadModal(draft));
      return;
    }

    if (customId.startsWith(PICKER_CUSTOM_ID_PREFIX.launch)) {
      const draftId = customId.slice(PICKER_CUSTOM_ID_PREFIX.launch.length);
      const draft = this.getOwnedDraft(draftId, interaction.user.id);
      if (!draft || !draft.prompt) {
        await interaction.update({
          content: "⏱️ This new-thread picker expired. Run `/new` again.",
          components: [],
        });
        return;
      }
      this.newThreadDrafts.delete(draftId);
      await interaction.update({
        content: "🚀 **Starting T3 Code thread…**",
        components: [],
      });
      try {
        const targetChannel = await this.resolveTargetTextChannel(interaction.channel, draft.channelId);
        if (!targetChannel) {
          await interaction.editReply({
            content: "Run `/new` inside a server text channel or one of its threads.",
            components: [],
          });
          return;
        }
        let sourceMessage: Message | undefined;
        if (draft.sourceMessageId && targetChannel.type === ChannelType.GuildText) {
          sourceMessage = await targetChannel.messages
            .fetch(draft.sourceMessageId)
            .catch(() => undefined);
          if (sourceMessage) {
            await sourceMessage.react("⏳").catch(() => undefined);
          }
        }
        let existingThread: ThreadChannel | undefined;
        if (draft.existingDiscordThreadId) {
          existingThread =
            (await this.getDiscordThreadChannel(draft.existingDiscordThreadId)) ?? undefined;
        }
        const result = await this.launchNewThreadSession({
          channel: targetChannel,
          userId: interaction.user.id,
          prompt: draft.prompt,
          projectId: draft.projectId,
          projectTitle: draft.projectTitle,
          environmentId: draft.environmentId,
          environmentLabel: draft.environmentLabel,
          provider: draft.providerInstanceId,
          model: draft.model,
          effort: draft.effort,
          extraOptions: draft.extraOptions,
          interactionMode: draft.interactionMode,
          customTitle: draft.title,
          worktree: draft.worktree,
          sourceMessage,
          existingThread,
        });
        if (
          draft.sourceMessageId ||
          draft.existingDiscordThreadId ||
          interaction.channel?.id === targetChannel.id
        ) {
          await interaction.deleteReply().catch(() =>
            interaction.message.delete().catch(() => undefined),
          );
        } else {
          await interaction.editReply({
            content: `✅ Started <#${result.discordThreadId}>`,
            components: [],
          });
        }
      } catch (err) {
        await interaction.editReply({
          content: `🔴 Error: ${sanitizeErrorForDiscord(err)}`,
          components: [],
        });
      }
    }
  }

  private async handleModalSubmit(interaction: ModalSubmitInteraction): Promise<void> {
    const access = checkDiscordAccess(this.config, interaction.guildId, interaction.user.id);
    if (!access.allowed) {
      await interaction.reply({
        content: "⛔ You are not authorized to use this T3 Code bot.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.threadResumeSubmit)) {
      const discordThreadId = interaction.customId.slice(
        PICKER_CUSTOM_ID_PREFIX.threadResumeSubmit.length,
      );
      const binding = this.store.getThreadByDiscordId(discordThreadId);
      if (!binding) {
        await interaction.reply({
          content: "This thread is no longer mapped to T3 Code.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const whenRaw = interaction.fields.getTextInputValue("when").trim();
      const promptRaw = interaction.fields.getTextInputValue("prompt").trim();
      const parsed = parseResumeWhenInput(whenRaw);
      if (!parsed.runAtMs) {
        await interaction.reply({
          content: `⚠️ ${parsed.error ?? "Invalid time."}`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await this.store.setScheduledResume({
        discordThreadId: binding.discordThreadId,
        t3ThreadId: binding.t3ThreadId,
        environmentId: binding.environmentId,
        runAt: new Date(parsed.runAtMs).toISOString(),
        prompt: promptRaw || DEFAULT_AUTO_RESUME_PROMPT,
        requestedByUserId: interaction.user.id,
        reason: `scheduled (${whenRaw})`,
      });
      await interaction.reply({
        content: `⏰ **Auto-resume scheduled** for ${formatDiscordTimestamp(parsed.runAtMs, "f")} (${formatDiscordTimestamp(parsed.runAtMs, "R")}).${promptRaw ? `\n> ${promptRaw.slice(0, 200)}` : ""}`,
        components: [buildScheduledResumeCancelRow(binding.discordThreadId)],
      });
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.threadQueueSubmit)) {
      const discordThreadId = interaction.customId.slice(
        PICKER_CUSTOM_ID_PREFIX.threadQueueSubmit.length,
      );
      const binding = this.store.getThreadByDiscordId(discordThreadId);
      if (!binding) {
        await interaction.reply({
          content: "This thread is no longer mapped to T3 Code.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const messageText = interaction.fields.getTextInputValue("message").trim();
      if (!messageText) {
        await interaction.reply({
          content: "Message cannot be empty.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.deferReply();
      try {
        const expanded = expandDiscordThreadMentions(messageText, (id) =>
          this.store.getThreadByDiscordId(id),
        );
        const sent = await this.t3.sendMessage({
          threadId: binding.t3ThreadId,
          message: expanded,
          mode: "queue",
          environmentId: binding.environmentId,
        });
        await this.markThreadEngaged(binding);
        this.queuedFollowUpThreads.add(binding.t3ThreadId);
        const threadChannel = interaction.channel?.isThread()
          ? interaction.channel
          : await this.getDiscordThreadChannel(binding.discordThreadId);
        if (threadChannel && !this.activeTurns.has(binding.t3ThreadId)) {
          const statusMsg = await this.createOrReplaceStatusMessage(binding, threadChannel);
          this.startActiveTurnTracker(binding, threadChannel, undefined, statusMsg);
        }
        await interaction.editReply(
          this.queuedReply(binding, interaction.user.id, messageText, sent?.runId),
        );
      } catch (err) {
        await interaction.editReply(`🔴 Failed to queue message: ${sanitizeErrorForDiscord(err)}`);
      }
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.secretAnswer)) {
      const card = this.getOpenSecretCard(
        interaction.customId.slice(PICKER_CUSTOM_ID_PREFIX.secretAnswer.length),
      );
      const binding = card && this.store.getThreadByDiscordId(card.discordThreadId);
      if (!card || !binding) {
        await interaction.reply({
          content:
            "⏱️ This request closed before you sent it, so nothing was saved. Use `/secret` to send it anyway.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const { values, missing } = readSecretRequestValues(card.request, (id) =>
        interaction.fields.getTextInputValue(id),
      );
      if (missing.length > 0 || values.length === 0) {
        await interaction.reply({
          content: `Nothing was sent. Still needed: ${missing.join(", ") || "a value"}.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      card.busy = true;
      try {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const files: Array<{ name: string; path: string }> = [];
        for (const { name, value } of values) {
          files.push({ name, path: await this.saveSecretFile(binding, name, value) });
        }
        await this.sendSecretReply(binding, formatSecretAnswer(card.request.label, files));
        await this.finishSecretCard(card, "saved");
        await interaction.editReply("🔒 Sent to the agent as a private file.");
      } catch (err) {
        card.busy = false;
        await interaction.editReply(`🔴 Failed to deliver secret: ${sanitizeErrorForDiscord(err)}`);
      }
      return;
    }

    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.secretSubmit)) {
      const discordThreadId = interaction.customId.slice(
        PICKER_CUSTOM_ID_PREFIX.secretSubmit.length,
      );
      const binding = this.store.getThreadByDiscordId(discordThreadId);
      if (!binding) {
        await interaction.reply({
          content: "Run `/secret` inside a mapped Discord thread.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const label = interaction.fields.getTextInputValue("label").trim();
      const secretValue = interaction.fields.getTextInputValue("value");
      if (!label || !secretValue) {
        await interaction.reply({
          content: "Both secret label and value are required.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const filePath = await this.saveSecretFile(binding, label, secretValue);

        await this.sendUserMessage({
          threadId: binding.t3ThreadId,
          message: `[Secret provided via Discord modal: "${label}". Saved to a private file: ${filePath} — read the value from this file and delete it immediately after use. Never echo the secret value in chat.]`,
          mode: "auto",
          environmentId: binding.environmentId,
        });
        await this.markThreadEngaged(binding);

        if (interaction.channel?.isThread()) {
          const statusMsg = await this.createOrReplaceStatusMessage(binding, interaction.channel);
          this.startActiveTurnTracker(binding, interaction.channel, undefined, statusMsg);
        }

        await interaction.editReply(
          `🔒 Saved secret **${label}** to a private \`0600\` file and sent its path to T3 Code (never posted to Discord).`,
        );
      } catch (err) {
        await interaction.editReply(`🔴 Failed to deliver secret: ${sanitizeErrorForDiscord(err)}`);
      }
      return;
    }

    if (!interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.submit)) return;
    const draftId = interaction.customId.slice(PICKER_CUSTOM_ID_PREFIX.submit.length);
    const draft = this.getOwnedDraft(draftId, interaction.user.id);
    if (!draft) {
      await interaction.reply({
        content: "⏱️ This new-thread picker expired. Run `/new` again.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const prompt = interaction.fields.getTextInputValue("prompt").trim();
    const titleInput = interaction.fields.getTextInputValue("title").trim();
    if (!prompt) {
      await interaction.reply({
        content: "Please provide a prompt to start the thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    this.newThreadDrafts.delete(draftId);
    if (interaction.isFromMessage()) {
      await interaction.update({
        content: "🚀 **Starting T3 Code thread…**",
        components: [],
      });
    } else {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    }

    try {
      const targetChannel = await this.resolveTargetTextChannel(interaction.channel, draft.channelId);
      if (!targetChannel) {
        await interaction.editReply({
          content: "Run `/new` inside a server text channel or one of its threads.",
          components: [],
        });
        return;
      }

      const result = await this.launchNewThreadSession({
        channel: targetChannel,
        userId: interaction.user.id,
        prompt,
        projectId: draft.projectId,
        projectTitle: draft.projectTitle,
        environmentId: draft.environmentId,
        environmentLabel: draft.environmentLabel,
        provider: draft.providerInstanceId,
        model: draft.model,
        effort: draft.effort,
        extraOptions: draft.extraOptions,
        interactionMode: draft.interactionMode,
        customTitle: titleInput || draft.title,
        worktree: draft.worktree,
      });

      if (interaction.channel?.id === targetChannel.id) {
        await interaction.deleteReply().catch(() => undefined);
      } else {
        await interaction.editReply({
          content: `✅ Started <#${result.discordThreadId}>`,
          components: [],
        });
      }
    } catch (err) {
      await interaction.editReply({
        content: `🔴 Error: ${sanitizeErrorForDiscord(err)}`,
        components: [],
      });
    }
  }

  // --- Slash Command Router ---

  private async handleSlashCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const access = checkDiscordAccess(this.config, interaction.guildId, interaction.user.id);
    if (!access.allowed) {
      await interaction.reply({
        content: "⛔ You are not authorized to use this T3 Code bot.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    try {
      switch (interaction.commandName) {
        case "update":
          await this.cmdUpdate(interaction);
          break;
        case "envs":
          await this.cmdEnvs(interaction);
          break;
        case "projects":
          await this.cmdProjects(interaction);
          break;
        case "project":
          await this.cmdProject(interaction);
          break;
        case "mcps":
          await this.cmdMcps(interaction);
          break;
        case "bind":
          await this.cmdBind(interaction);
          break;
        case "threads":
          await this.cmdThreads(interaction);
          break;
        case "new":
        case "ask":
          await this.cmdNew(interaction);
          break;
        case "cmd":
          await this.cmdCustomSlash(interaction);
          break;
        case "attach":
          await this.cmdAttach(interaction);
          break;
        case "send":
          await this.cmdSend(interaction);
          break;
        case "status":
          await this.cmdStatus(interaction);
          break;
        case "stop":
          await this.cmdStop(interaction);
          break;
        case "models":
          await this.cmdModels(interaction);
          break;
        case "answer":
          await this.cmdAnswer(interaction);
          break;
        case "usage":
          await this.cmdUsage(interaction);
          break;
        case "done":
          await this.cmdDone(interaction);
          break;
        case "secret":
          await this.cmdSecret(interaction);
          break;
        case "queue":
          await this.cmdQueue(interaction);
          break;
        case "resume":
          await this.cmdResume(interaction);
          break;
        case "delete":
          await this.cmdDelete(interaction);
          break;
        case "rename":
          await this.cmdRename(interaction);
          break;
        case "sync":
          await this.cmdSync(interaction);
          break;
        case "ops":
          await this.cmdOps(interaction);
          break;
        case "fork":
          await this.cmdFork(interaction);
          break;
        case "schedules":
          await this.cmdSchedules(interaction);
          break;
        case "help":
          await interaction.reply({
            content: buildHelpText({
              usageEnabled: this.config.usageEnabled,
              updateEnabled: Boolean(this.config.updateCommand),
            }),
            flags: MessageFlags.Ephemeral,
          });
          break;
        case "pr":
          await this.cmdPr(interaction);
          break;
        default:
          await interaction.reply({
            content: `Unknown command: \`/${interaction.commandName}\``,
            flags: MessageFlags.Ephemeral,
          });
      }
    } catch (err) {
      const msg = `🔴 Error: ${sanitizeErrorForDiscord(err)}`;
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: msg }).catch(() => undefined);
      } else {
        await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral }).catch(() => undefined);
      }
    }
  }

  private async cmdEnvs(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const res = await this.t3.listEnvironmentLinks();
    this.envCache = { fetchedAt: Date.now(), localId: res.environmentId, links: res.links };

    const currentEnv = await this.resolveEnvironment(undefined, interaction.channel);
    const { categoryId } = this.getChannelContext(interaction.channel);
    const catBound = categoryId ? this.store.getCategoryEnvironment(categoryId) : undefined;

    const [localRead, linkReads] = await Promise.all([
      this.t3.readEnvironment().catch(() => undefined),
      Promise.all(
        res.links.map((link) =>
          link.status === "reachable"
            ? this.t3.readEnvironment(link.environmentId).catch(() => undefined)
            : Promise.resolve(undefined),
        ),
      ),
    ]);

    const localMetrics = formatMachineMetrics(localRead);
    const localVer = localRead?.serverVersion ? ` · \`v${localRead.serverVersion}\`` : "";
    const lines: string[] = [
      `• 🏠 **${localEnvLabel(this.config.localEnvLabel)}**${res.environmentId ? ` (\`${res.environmentId}\`)` : ""}${localMetrics}${localVer}${!currentEnv.environmentId ? " ⭐ *(active here)*" : ""}`,
    ];

    res.links.forEach((link, idx) => {
      const badge = link.status === "reachable" ? "🟢 reachable" : `🔴 ${link.status}`;
      const active = currentEnv.environmentId === link.environmentId ? " ⭐ *(active here)*" : "";
      const access = link.access ? ` · \`${link.access}\`` : "";
      const read = linkReads[idx];
      const metrics = link.status === "reachable" ? formatMachineMetrics(read) : "";
      const ver = read?.serverVersion ? ` · \`v${read.serverVersion}\`` : "";
      lines.push(
        `• **${link.label}** (\`${link.environmentId}\`) — ${badge}${access}${metrics}${ver}${active}`,
      );
    });

    const catNote = catBound
      ? `\n*This channel's Discord category is bound to **${catBound.environmentLabel}**.*`
      : "";
    const footer = `\n\nUse \`/bind environment:<name> category:true\` inside any channel of a machine's category to bind the whole category, or \`/bind environment:<name> project:<name>\` for a single channel.${catNote}`;

    await interaction.editReply(`**Linked T3 Code Environments**\n\n${lines.join("\n")}${footer}`);
  }

  private async cmdProjects(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const envInput = interaction.options.getString("environment");
    const env = await this.resolveEnvironment(envInput, interaction.channel);
    if (env.notFound) {
      await interaction.editReply(
        `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
      );
      return;
    }

    const projects = (await this.t3.listProjects(env.environmentId)).filter((p) => !p.archived);
    this.projectCache.set(env.environmentId ?? "__local__", { fetchedAt: Date.now(), projects });

    if (projects.length === 0) {
      await interaction.editReply(`No active T3 Code projects found on **${env.label}**.`);
      return;
    }

    const { textChannelId } = this.getChannelContext(interaction.channel);
    const bound = textChannelId ? this.store.getChannelProject(textChannelId) : undefined;
    const lines = projects.map((p) => {
      const marker =
        bound?.t3ProjectId === p.id && bound.environmentId === env.environmentId
          ? " ⭐ *(bound to this channel)*"
          : "";
      const root = p.workspaceRoot ? ` — \`${p.workspaceRoot}\`` : "";
      return `• **${p.title}** (\`${p.id}\`)${root}${marker}`;
    });

    const header = `**T3 Code Projects — ${env.label} (${projects.length})**\nUse \`/bind project:<name>\` to bind this channel, or \`/new\` to start a session.\n\n`;
    const chunks = chunkMarkdownForDiscord(header + lines.join("\n"));
    await interaction.editReply(chunks[0] ?? header);
    for (let i = 1; i < chunks.length; i++) {
      await interaction.followUp(chunks[i]!);
    }
  }

  private async cmdBind(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    if (!interaction.channel || interaction.channel.isThread()) {
      await interaction.editReply("Run `/bind` in a regular text channel, not inside a thread.");
      return;
    }

    const envInput = interaction.options.getString("environment");
    const projectInput = interaction.options.getString("project");
    const bindCategory = interaction.options.getBoolean("category") ?? false;

    if (!envInput && !projectInput && !bindCategory) {
      await interaction.editReply(
        "Specify `environment:`, `project:`, or `category:true`. Example: `/bind environment:laptop category:true` or `/bind project:my-app`.",
      );
      return;
    }

    const env = await this.resolveEnvironment(envInput, interaction.channel);
    if (env.notFound) {
      await interaction.editReply(
        `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
      );
      return;
    }

    if (bindCategory) {
      const textChannel = interaction.channel as TextChannel;
      if (!textChannel.parentId) {
        await interaction.editReply(
          "This channel is not inside a Discord category. Move it into a category first, or run `/bind` without `category:true`.",
        );
        return;
      }
      await this.store.setCategoryEnvironment(
        textChannel.parentId,
        env.environmentId,
        env.label,
      );
      const catName = textChannel.parent?.name ?? textChannel.parentId;
      if (!projectInput) {
        await interaction.editReply(
          `✅ Bound Discord category **${catName}** to T3 Code environment **${env.label}**${env.environmentId ? ` (\`${env.environmentId}\`)` : ""}.\nEvery text channel in this category will automatically use **${env.label}** for \`/projects\`, \`/bind\`, \`/threads\`, \`/new\`, and \`/attach\`.`,
        );
        return;
      }
    }

    if (!projectInput) {
      await this.store.setChannelProject(
        interaction.channelId,
        undefined,
        undefined,
        env.environmentId,
        env.label,
      );
      await interaction.editReply(
        `✅ Bound this channel to T3 Code environment **${env.label}**${env.environmentId ? ` (\`${env.environmentId}\`)` : ""}.\nCommands run here will target **${env.label}** (run \`/bind environment:${env.label} category:true\` to bind the whole Discord category).`,
      );
      return;
    }

    const project = await this.resolveProject(projectInput, env.environmentId);
    if (!project) {
      await interaction.editReply(
        `Project \`${projectInput}\` not found on **${env.label}**. Run \`/projects\` to see available projects.`,
      );
      return;
    }
    await this.store.setChannelProject(
      interaction.channelId,
      project.id,
      project.title,
      env.environmentId,
      env.label,
    );
    const catSuffix = bindCategory
      ? ` (and bound category **${(interaction.channel as TextChannel).parent?.name ?? ""}** to **${env.label}**)`
      : "";
    await interaction.editReply(
      `✅ Bound this channel to **${project.title}** (\`${project.id}\`) on **${env.label}**${catSuffix}.\nAny \`/new\` or \`/threads\` command run here will default to this project.`,
    );
  }

  private async cmdThreads(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const envInput = interaction.options.getString("environment");
    const env = await this.resolveEnvironment(envInput, interaction.channel);
    if (env.notFound) {
      await interaction.editReply(
        `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
      );
      return;
    }

    const query = interaction.options.getString("query")?.trim();
    const projectInput = interaction.options.getString("project");
    const statusFilter = interaction.options.getString("status") ?? "all";
    const limit = interaction.options.getInteger("limit") ?? 15;

    let projectId: string | undefined;
    let projectLabel = "All Projects";
    if (projectInput && projectInput.trim().toLowerCase() !== "all") {
      const resolved = await this.resolveProject(projectInput, env.environmentId);
      if (!resolved) {
        await interaction.editReply(`Project \`${projectInput}\` not found on **${env.label}**.`);
        return;
      }
      projectId = resolved.id;
      projectLabel = resolved.title;
    } else if (!projectInput) {
      const { textChannelId } = this.getChannelContext(interaction.channel);
      const bound = textChannelId ? this.store.getChannelProject(textChannelId) : undefined;
      if (bound?.t3ProjectId && bound.environmentId === env.environmentId) {
        projectId = bound.t3ProjectId;
        projectLabel = bound.t3ProjectTitle ?? bound.t3ProjectId;
      }
    }

    let threads: T3ThreadSummary[];
    if (query) {
      const matches = await this.t3.searchThreads({
        query,
        projectId,
        limit,
        environmentId: env.environmentId,
      });
      threads = matches.map((m) => ({
        threadId: m.threadId,
        projectId: m.projectId,
        title: m.title,
        link: m.link,
        status: m.source ? `match:${m.source}` : "match",
      }));
    } else {
      const statuses =
        statusFilter === "running"
          ? ["running", "starting", "preparing", "queued"]
          : statusFilter === "waiting"
            ? ["waiting"]
            : statusFilter === "completed"
              ? ["completed", "idle"]
              : statusFilter === "failed"
                ? ["failed", "interrupted", "cancelled"]
                : undefined;

      threads = await this.t3.listThreads({
        projectId,
        statuses,
        limit,
        environmentId: env.environmentId,
      });
    }
    if (threads.length === 0) {
      await interaction.editReply(
        query
          ? `No T3 Code threads matching \`${query}\` in **${projectLabel}** on **${env.label}**.`
          : `No T3 Code threads found for **${projectLabel}** on **${env.label}** (filter: \`${statusFilter}\`).`,
      );
      return;
    }

    const lines = threads.map((t) => {
      const badge = formatStatusBadge(t.status);
      const mapped = this.store.getThreadByT3Id(t.threadId);
      const mappedNote = mapped ? ` → <#${mapped.discordThreadId}>` : "";
      const modelNote =
        t.providerInstanceId && t.model ? ` · \`${t.providerInstanceId}/${t.model}\`` : "";
      return `• ${badge} **${t.title ?? "Untitled"}**${modelNote}${mappedNote}\n  ID: \`${t.threadId}\``;
    });

    const envTag = env.environmentId ? ` [${env.label}]` : "";
    const header = `**T3 Code Threads — ${projectLabel}${envTag}** (${threads.length} shown · filter: \`${statusFilter}\`)\nPick any thread from the dropdown below to open & interact with it in Discord:\n\n`;
    const chunks = chunkMarkdownForDiscord(header + lines.join("\n"));

    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId(env.environmentId ? `t3_attach_thread:${env.environmentId}` : "t3_attach_thread")
      .setPlaceholder("Select an old or running T3 Code thread to attach…")
      .addOptions(
        threads.slice(0, 25).map((t) => {
          const emoji =
            t.status === "running"
              ? "🟡"
              : t.status === "waiting"
                ? "🔔"
                : t.status === "failed"
                  ? "🔴"
                  : "🟢";
          return new StringSelectMenuOptionBuilder()
            .setLabel(`${emoji} ${t.title ?? "Untitled"}`.slice(0, 100))
            .setDescription(
              `${t.status ?? "unknown"}${t.model ? ` · ${t.model}` : ""} · ${t.threadId.slice(0, 8)}`.slice(
                0,
                100,
              ),
            )
            .setValue(this.encodeThreadIdForDiscord(t.threadId));
        }),
      );
    const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu);

    if (chunks.length === 1) {
      await interaction.editReply({ content: chunks[0] ?? header, components: [row] });
    } else {
      await interaction.editReply(chunks[0] ?? header);
      for (let i = 1; i < chunks.length; i++) {
        const isLast = i === chunks.length - 1;
        await interaction.followUp({
          content: chunks[i]!,
          ...(isLast ? { components: [row] } : {}),
        });
      }
    }
  }

  private async createProjectDiscordThread(
    channel: ProjectChannel,
    params: {
      name: string;
      reason: string;
      starterContent?: string;
      sourceMessage?: Message;
    },
  ): Promise<{ thread: ThreadChannel; sentStarter: boolean }> {
    if (channel.type === ChannelType.GuildForum) {
      const thread = await channel.threads.create({
        name: params.name,
        autoArchiveDuration: 1440,
        reason: params.reason,
        message: {
          content: (params.starterContent ?? "🚀 **T3 Code Session**").slice(0, 1990),
          flags: MessageFlags.SuppressNotifications,
        },
      });
      return { thread, sentStarter: true };
    }
    if (params.sourceMessage) {
      const thread = await params.sourceMessage.startThread({
        name: params.name,
        autoArchiveDuration: 1440,
        reason: params.reason,
      });
      return { thread, sentStarter: false };
    }
    const thread = await channel.threads.create({
      name: params.name,
      autoArchiveDuration: 1440,
      reason: params.reason,
    });
    return { thread, sentStarter: false };
  }

  private async launchNewThreadSession(params: {
    channel: ProjectChannel;
    userId: string;
    prompt: string;
    projectId?: string;
    projectTitle: string;
    environmentId?: string;
    environmentLabel?: string;
    provider?: string;
    model?: string;
    effort?: string;
    extraOptions?: Record<string, string | boolean>;
    interactionMode?: "default" | "plan";
    customTitle?: string;
    worktree?: string;
    sourceMessage?: Message;
    existingThread?: ThreadChannel;
  }): Promise<{ discordThreadId: string; t3ThreadId: string; summary: string }> {
    const {
      channel,
      userId,
      prompt,
      projectId,
      projectTitle,
      environmentId,
      environmentLabel,
      provider,
      model,
      effort,
      extraOptions,
      interactionMode,
      customTitle,
      worktree,
      sourceMessage,
      existingThread,
    } = params;

    const modelOptions =
      provider && model
        ? await this.resolveModelOptions(provider, model, effort, environmentId, extraOptions)
        : undefined;

    if (provider && model) {
      await this.store.setUserPreference(userId, {
        providerInstanceId: provider,
        model,
        effort,
        interactionMode,
      });
    }

    const title = customTitle ?? DEFAULT_PENDING_THREAD_TITLE;
    const outgoingPrompt = expandDiscordThreadMentions(prompt, (id) =>
      this.store.getThreadByDiscordId(id),
    );
    const metaParts = [
      ...(environmentId ? [`**Env:** \`${environmentLabel ?? environmentId}\``] : []),
      `**Project:** ${projectTitle}`,
      ...(provider && model ? [`**Model:** \`${provider}/${model}\``] : []),
      ...(effort ? [`**Effort:** \`${effort}\``] : []),
      ...(interactionMode ? [`**Mode:** \`${interactionMode}\``] : []),
      ...(worktree ? [`**Worktree base:** \`${worktree}\``] : []),
    ];

    this.activeLaunches += 1;
    let launched: Awaited<ReturnType<T3McpClient["launchThread"]>>;
    let baseTitle: string;
    let discordThread: ThreadChannel;
    let sentStarter = false;
    let binding: ThreadBinding;
    try {
      launched = await this.t3.launchThread({
        projectId,
        scratch: !projectId,
        title,
        generateTitle: !customTitle,
        message: outgoingPrompt,
        providerInstanceId: provider,
        model,
        modelOptions,
        interactionMode,
        worktreeBaseRef: worktree,
        environmentId,
      });
      this.attemptedAutoAttachIds.add(launched.threadId);

      baseTitle = (launched.title ?? "").trim() || title;
      if (!customTitle && isPlaceholderThreadTitle(baseTitle)) {
        const deadline = Date.now() + TITLE_WAIT_TIMEOUT_MS;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, TITLE_WAIT_POLL_MS));
          const readRes = await this.t3
            .readThread({
              threadId: launched.threadId,
              view: "messages",
              limit: 1,
              environmentId,
            })
            .catch(() => undefined);
          const generatedTitle = readRes ? readThreadMeta(readRes).title?.trim() : undefined;
          if (generatedTitle && !isPlaceholderThreadTitle(generatedTitle)) {
            baseTitle = generatedTitle;
            break;
          }
        }
      }
      if (!customTitle && isPlaceholderThreadTitle(baseTitle)) {
        const fallbackTitle =
          deriveFallbackThreadTitle(outgoingPrompt) || DEFAULT_FALLBACK_THREAD_TITLE;
        const renamedTitle = await this.tryRenameT3ThreadTitle(
          launched.threadId,
          fallbackTitle,
          environmentId,
        );
        baseTitle = renamedTitle ?? fallbackTitle;
      }

      const fullMetaParts = [
        ...metaParts.slice(0, 2),
        `**T3 Thread:** \`${launched.threadId}\``,
        ...metaParts.slice(2),
      ];
      const starterContent = sourceMessage
        ? `🚀 **T3 Code Session Started**\n${fullMetaParts.join(" · ")}`
        : `🚀 **T3 Code Session Started**\n${fullMetaParts.join(" · ")}\n\n> ${prompt.slice(0, 1400)}`;

      const threadName = buildDiscordThreadName({
        title: baseTitle,
        model,
        effort,
        status: "working",
      });
      if (existingThread) {
        discordThread = existingThread;
        sentStarter = false;
        if (discordThread.name !== threadName) {
          this.threadRenamer.schedule(discordThread, threadName);
        }
      } else {
        const created = await this.createProjectDiscordThread(channel, {
          name: threadName,
          reason: `T3 Code session ${launched.threadId}`,
          starterContent,
          sourceMessage,
        });
        discordThread = created.thread;
        sentStarter = created.sentStarter;
      }
      await discordThread.members.add(userId).catch(() => undefined);

      binding = await this.store.bindThread({
        discordThreadId: discordThread.id,
        discordChannelId: channel.id,
        t3ThreadId: launched.threadId,
        t3ProjectId: projectId,
        t3ProjectTitle: projectTitle,
        t3ThreadLink: launched.link,
        environmentId,
        environmentLabel,
        baseTitle,
        currentModel: model,
        currentEffort: effort,
        currentStatus: "working",
        lastReadPosition: -1,
        createdByUserId: userId,
        silent: false,
      });

      if (!sentStarter) {
        await discordThread.send({
          content: starterContent,
          flags: MessageFlags.SuppressNotifications,
        });
      }
    } finally {
      this.activeLaunches = Math.max(0, this.activeLaunches - 1);
    }

    const statusMsg = await this.createOrReplaceStatusMessage(binding, discordThread);
    this.startActiveTurnTracker(binding, discordThread, sourceMessage, statusMsg);

    const envSummary = environmentId ? ` on \`${environmentLabel ?? environmentId}\`` : "";
    const modelSummary =
      provider && model
        ? ` using \`${provider}/${model}\`${effort ? ` (\`${effort}\`)` : ""}`
        : "";
    return {
      discordThreadId: discordThread.id,
      t3ThreadId: launched.threadId,
      summary: `✅ Started T3 Code thread in <#${discordThread.id}> (\`${launched.threadId}\`)${envSummary}${modelSummary}. Reply directly in that thread to continue the conversation.`,
    };
  }

  private async resolveTargetTextChannel(
    channel: ChatInputCommandInteraction["channel"] | ButtonInteraction["channel"] | ModalSubmitInteraction["channel"],
    fallbackChannelId?: string,
  ): Promise<ProjectChannel | undefined> {
    if (isProjectChannel(channel)) {
      return channel;
    }
    if (channel?.isThread() && isProjectChannel(channel.parent)) {
      return channel.parent;
    }
    if (fallbackChannelId) {
      const fetched = await this.client.channels.fetch(fallbackChannelId).catch(() => null);
      if (isProjectChannel(fetched)) {
        return fetched;
      }
    }
    return undefined;
  }

  private async cmdNew(interaction: ChatInputCommandInteraction): Promise<void> {
    const channel = await this.resolveTargetTextChannel(interaction.channel);
    if (!channel) {
      await interaction.reply({
        content:
          "Run `/new` inside a server text channel or one of its threads so I can create a Discord thread for the session.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const sourceBinding = interaction.channel?.isThread()
      ? this.store.getThreadByDiscordId(interaction.channel.id)
      : undefined;

    const prompt = interaction.options.getString("prompt")?.trim() || undefined;
    const projectInput = interaction.options.getString("project");
    const envInput = interaction.options.getString("environment");
    const customTitle = interaction.options.getString("title")?.trim() || undefined;
    let provider = interaction.options.getString("provider") ?? undefined;
    const rawModel = interaction.options.getString("model") ?? undefined;
    const decodedModel = rawModel ? decodeModelKey(rawModel) : undefined;
    if (!provider && decodedModel?.providerInstanceId) {
      provider = decodedModel.providerInstanceId;
    }
    const model = decodedModel?.modelId;
    const effort = interaction.options.getString("effort") ?? undefined;
    const interactionMode =
      (interaction.options.getString("mode") as "default" | "plan" | null) ?? undefined;
    const worktree = interaction.options.getString("worktree") ?? undefined;

    // Fast path: whenever a prompt is provided (/ask or /new prompt:...), launch immediately
    // using explicit overrides or the user's saved default model & effort.
    // Bare /new (no prompt) opens the interactive Model + Effort picker.
    const shouldShowPicker = !prompt;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const env = await this.resolveEnvironment(envInput ?? sourceBinding?.environmentId, channel);
    if (env.notFound) {
      await interaction.editReply(
        `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
      );
      return;
    }

    let resolvedProject: T3Project | undefined;
    let projectId: string | undefined;
    let projectTitle = "Scratch";
    if (projectInput) {
      resolvedProject = await this.resolveProject(projectInput, env.environmentId);
      if (!resolvedProject) {
        await interaction.editReply(
          `Project \`${projectInput}\` not found on **${env.label}**. Run \`/projects\` to see available projects.`,
        );
        return;
      }
      projectId = resolvedProject.id;
      projectTitle = resolvedProject.title;
    } else if (sourceBinding?.t3ProjectId && sourceBinding.environmentId === env.environmentId) {
      projectId = sourceBinding.t3ProjectId;
      projectTitle = sourceBinding.t3ProjectTitle ?? sourceBinding.t3ProjectId;
      const projects = await this.getProjectsCached(env.environmentId).catch(() => []);
      resolvedProject = projects.find((p) => p.id === sourceBinding.t3ProjectId);
    } else {
      const bound = this.store.getChannelProject(channel.id);
      if (bound?.t3ProjectId && bound.environmentId === env.environmentId) {
        projectId = bound.t3ProjectId;
        projectTitle = bound.t3ProjectTitle ?? bound.t3ProjectId;
        const projects = await this.getProjectsCached(env.environmentId).catch(() => []);
        resolvedProject = projects.find((p) => p.id === bound.t3ProjectId);
      }
    }

    if (shouldShowPicker) {
      const providers = await this.getEnabledProvidersCached(env.environmentId);
      const catalog = buildModelCatalog(providers);
      const userPref = this.store.getUserPreference(interaction.user.id);
      const initial = resolveInitialSelection({
        catalog,
        explicitProvider: provider,
        explicitModel: model,
        explicitEffort: effort,
        userPreference: userPref,
        project: resolvedProject,
      });

      this.pruneExpiredDrafts();
      const draft: NewThreadDraft = {
        id: crypto.randomBytes(6).toString("hex"),
        userId: interaction.user.id,
        channelId: channel.id,
        environmentId: env.environmentId,
        environmentLabel: env.environmentId ? env.label : undefined,
        projectId,
        projectTitle,
        prompt,
        title: customTitle,
        worktree,
        providerInstanceId: initial.providerInstanceId,
        model: initial.model,
        effort: initial.effort,
        interactionMode: interactionMode ?? userPref?.interactionMode ?? "default",
        createdAt: Date.now(),
        catalog,
      };
      this.newThreadDrafts.set(draft.id, draft);
      await interaction.editReply(renderNewThreadPicker(draft, catalog));
      return;
    }

    // If user didn't specify a model/provider on fast launch, resolve from saved preference / project / catalog defaults
    let resolvedEffort = effort;
    let resolvedMode = interactionMode;
    if (!provider && !model) {
      const providers = await this.getEnabledProvidersCached(env.environmentId).catch(() => []);
      const catalog = buildModelCatalog(providers);
      const userPref = this.store.getUserPreference(interaction.user.id);
      const initial = resolveInitialSelection({
        catalog,
        explicitEffort: effort,
        userPreference: userPref,
        project: resolvedProject,
      });
      provider = initial.providerInstanceId;
      resolvedEffort = initial.effort;
      resolvedMode = interactionMode ?? userPref?.interactionMode ?? "default";
      const result = await this.launchNewThreadSession({
        channel,
        userId: interaction.user.id,
        prompt: prompt!,
        projectId,
        projectTitle,
        environmentId: env.environmentId,
        environmentLabel: env.environmentId ? env.label : undefined,
        provider,
        model: initial.model,
        effort: resolvedEffort,
        interactionMode: resolvedMode,
        customTitle,
        worktree,
      });
      if (interaction.channel?.id === channel.id) {
        await interaction.deleteReply().catch(() => undefined);
      } else {
        await interaction.editReply(`✅ Started <#${result.discordThreadId}>`);
      }
      return;
    }

    // If user picked a bare model without provider, auto-resolve the provider from capabilities
    if (model && !provider) {
      const providers = await this.getEnabledProvidersCached(env.environmentId).catch(() => []);
      const found = providers.find((p) => p.models?.some((m) => m.id === model));
      if (found) provider = found.providerInstanceId;
    }

    if ((provider && !model) || (!provider && model)) {
      await interaction.editReply(
        "When overriding the model, provide both `provider` and `model` (use autocomplete or run `/new` without arguments for the interactive picker).",
      );
      return;
    }

    const result = await this.launchNewThreadSession({
      channel,
      userId: interaction.user.id,
      prompt: prompt!,
      projectId,
      projectTitle,
      environmentId: env.environmentId,
      environmentLabel: env.environmentId ? env.label : undefined,
      provider,
      model,
      effort,
      interactionMode,
      customTitle,
      worktree,
    });

    if (interaction.channel?.id === channel.id) {
      await interaction.deleteReply().catch(() => undefined);
    } else {
      await interaction.editReply(`✅ Started <#${result.discordThreadId}>`);
    }
  }

  private async attachThreadToChannel(
    channel: ProjectChannel,
    threadId: string,
    userId: string | undefined,
    environmentId?: string,
    environmentLabel?: string,
    options?: {
      isSubagent?: boolean;
      parentDiscordThreadId?: string;
      taskDescription?: string;
      silent?: boolean;
    },
  ): Promise<string> {
    const existing = this.store.getThreadByT3Id(threadId);
    let movedFromThreadId: string | undefined;
    if (existing) {
      if (existing.discordChannelId === channel.id) {
        return `This T3 Code thread is already attached in this channel at <#${existing.discordThreadId}>.`;
      }
      // Re-attaching in a different channel: cleanly move the binding here
      this.stopActiveTurnTracker(threadId);
      movedFromThreadId = existing.discordThreadId;
      await this.store.unbindThread(existing.discordThreadId);
    }

    const [readRes, configRes] = await Promise.all([
      this.t3.readThread({
        threadId,
        view: "messages",
        limit: 10,
        environmentId,
      }),
      this.t3.configureThread({ threadId, environmentId }).catch(() => ({})),
    ]);
    const meta = readThreadMeta(readRes);
    const cfg = extractModelAndEffortFromConfig(configRes);
    const currentModel = cfg.model ?? meta.model;
    const currentEffort = cfg.effort;
    const title = meta.title ?? `Thread ${threadId.slice(0, 8)}`;
    const maxPos = highestPosition(readRes, -1);

    const parentT3ThreadId =
      readRes.thread?.parentThreadId ?? readRes.thread?.delegatedByThreadId ?? undefined;
    const parentDiscordThreadId =
      options?.parentDiscordThreadId ??
      (parentT3ThreadId ? this.store.getThreadByT3Id(parentT3ThreadId)?.discordThreadId : undefined);
    const isSubagent = Boolean(
      options?.isSubagent || readRes.thread?.isSubagentChild || parentT3ThreadId,
    );
    // Spawned subagent threads and auto-discovered T3 threads stay silent until
    // the user writes directly in Discord.
    const attachSilent = options?.silent === true || isSubagent;
    const membersToAdd = userId ? [userId] : Array.from(this.config?.allowedUserIds ?? []);

    let initialUserItem = extractInitialUserMessage(readRes);
    if (!initialUserItem && readRes.earlierPosition !== undefined) {
      const earliestRes = await this.t3
        .readThread({
          threadId,
          view: "messages",
          afterPosition: -1,
          limit: 5,
          environmentId,
        })
        .catch(() => undefined);
      if (earliestRes) {
        initialUserItem = extractInitialUserMessage(earliestRes);
      }
    }
    let initialUserText = "";
    if (initialUserItem) {
      initialUserText = (
        initialUserItem.textTruncated
          ? await this.t3.readFullItemText(threadId, initialUserItem, environmentId)
          : String(initialUserItem.text ?? initialUserItem.content ?? "")
      ).trim();
    }

    const activeStatus = latestThreadRun(readRes)?.status ?? meta.status;
    const initialStatusKind: ThreadStatusKind = hasPendingInput(readRes, activeStatus)
      ? "waiting"
      : !isSettledStatus(activeStatus)
        ? getPendingSubagents(readRes).length > 0
          ? "delegating"
          : "working"
        : activeStatus === "failed"
          ? "failed"
          : "idle";
    const envPart = environmentId ? ` · **Env:** \`${environmentLabel ?? environmentId}\`` : "";
    const modelPart =
      meta.providerInstanceId && meta.model
        ? ` · **Model:** \`${meta.providerInstanceId}/${meta.model}\``
        : "";
    const parentPart = parentDiscordThreadId ? ` · **Parent:** <#${parentDiscordThreadId}>` : "";
    const attachHeader = isSubagent
      ? "🤖 **Attached Subagent Thread**"
      : "🔗 **Attached T3 Code thread**";
    // Mentioning users in the starter message adds them to the thread (so it shows
    // in their Discord list) without the RECIPIENT_ADD system message that pings.
    const starterMentionLine =
      attachSilent && membersToAdd.length > 0
        ? `\n\n-# ${membersToAdd.map((id) => `<@${id}>`).join(" ")}`
        : "";
    const attachStarter = `${attachHeader}\n**Status:** ${formatStatusBadge(meta.status)}${envPart}${modelPart}${parentPart} · **ID:** \`${threadId}\`\nReply directly in this thread to send follow-up instructions, or use \`/models\` to change model/thinking effort.${starterMentionLine}`;

    const created = await this.createProjectDiscordThread(channel, {
      name: buildDiscordThreadName({
        title,
        model: currentModel,
        effort: currentEffort,
        status: initialStatusKind,
      }),
      reason: `Attached T3 Code session ${threadId}`,
      starterContent: attachStarter,
    });
    const discordThread = created.thread;
    const binding = await this.store.bindThread({
      discordThreadId: discordThread.id,
      discordChannelId: channel.id,
      t3ThreadId: threadId,
      t3ThreadLink: meta.link,
      environmentId,
      environmentLabel,
      baseTitle: title,
      currentModel,
      currentEffort,
      currentStatus: initialStatusKind,
      lastReadPosition: maxPos,
      createdByUserId: userId ?? "auto",
      silent: attachSilent,
    });

    if (!created.sentStarter) {
      await discordThread.send({
        content: attachStarter,
        flags: MessageFlags.SuppressNotifications,
      });
    }

    if (initialUserText) {
      const contextHeading = isSubagent
        ? `📋 **Delegated task context**${parentDiscordThreadId ? ` (from <#${parentDiscordThreadId}>)` : ""}:`
        : "💬 **Initial prompt:**";
      await this.sendChunked(
        discordThread,
        `${contextHeading}\n\n${initialUserText}`,
        undefined,
        { suppressNotifications: true },
      );
    } else if (isSubagent && options?.taskDescription) {
      const parentSuffix = parentDiscordThreadId ? ` (from <#${parentDiscordThreadId}>)` : "";
      await this.sendChunked(
        discordThread,
        `📋 **Delegated task**${parentSuffix}:\n\n${options.taskDescription}`,
        undefined,
        { suppressNotifications: true },
      );
    }

    const recent = extractAssistantItems(readRes);
    const lastReply = recent[recent.length - 1]?.text;
    if (lastReply) {
      await this.sendChunked(discordThread, `**Latest agent message:**\n\n${lastReply}`, undefined, {
        suppressNotifications: true,
      });
    }

    if (!attachSilent && membersToAdd.length > 0) {
      for (const memberId of membersToAdd) {
        await discordThread.members.add(memberId).catch(() => undefined);
      }
    }

    // If the thread is actively running right now, immediately start tracking its live output!
    if (!isSettledStatus(activeStatus)) {
      const statusMsg = await this.createOrReplaceStatusMessage(
        binding,
        discordThread,
        "🟡 **Agent is currently working…**",
      );
      this.startActiveTurnTracker(binding, discordThread, undefined, statusMsg);
    }

    return movedFromThreadId
      ? `✅ Moved \`${title}\` from <#${movedFromThreadId}> to <#${discordThread.id}>.`
      : `✅ Attached \`${title}\` to <#${discordThread.id}>.`;
  }

  private async cmdAttach(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const channel = interaction.channel;
    if (!isProjectChannel(channel)) {
      await interaction.editReply("Run `/attach` inside a server text or forum channel.");
      return;
    }
    const envInput = interaction.options.getString("environment");
    const env = await this.resolveEnvironment(envInput, channel);
    if (env.notFound) {
      await interaction.editReply(
        `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
      );
      return;
    }
    const rawThreadId = interaction.options.getString("thread_id", true).trim();
    const threadId = this.resolveThreadIdFromDiscord(rawThreadId);
    const replyText = await this.attachThreadToChannel(
      channel as TextChannel,
      threadId,
      interaction.user.id,
      env.environmentId,
      env.environmentId ? env.label : undefined,
    );
    await interaction.editReply(replyText);
  }

  private resolveTargetThreadId(interaction: ChatInputCommandInteraction): {
    t3ThreadId?: string;
    binding?: ThreadBinding;
  } {
    const explicit = interaction.options.getString("thread_id")?.trim();
    if (explicit) {
      return { t3ThreadId: explicit, binding: this.store.getThreadByT3Id(explicit) };
    }
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    return { t3ThreadId: binding?.t3ThreadId, binding };
  }

  private async cmdSend(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const { t3ThreadId, binding } = this.resolveTargetThreadId(interaction);
    if (!t3ThreadId) {
      await interaction.editReply(
        "Run `/send` inside a mapped Discord thread, or pass `thread_id:` explicitly.",
      );
      return;
    }

    const message = expandDiscordThreadMentions(
      interaction.options.getString("message", true),
      (id) => this.store.getThreadByDiscordId(id),
    );
    const mode = (interaction.options.getString("mode") as "auto" | "queue" | "steer" | "restart" | null) ?? "auto";
    const freshContext = interaction.options.getBoolean("fresh_context") ?? false;

    let sent: { runId?: string; status?: string } | undefined;
    await this.withThreadLock(t3ThreadId, async () => {
      sent = await this.sendUserMessage({
        threadId: t3ThreadId,
        message,
        mode,
        freshContext,
        environmentId: binding?.environmentId,
      });

      if (mode === "queue") {
        this.queuedFollowUpThreads.add(t3ThreadId);
      }

      if (binding) {
        await this.markThreadEngaged(binding);
      }
      if (binding && interaction.channel?.isThread()) {
        const statusMsg = await this.createOrReplaceStatusMessage(binding, interaction.channel);
        this.startActiveTurnTracker(binding, interaction.channel, undefined, statusMsg);
      }
    });

    if (mode === "queue" || (mode !== "restart" && sent?.status === "queued")) {
      await interaction.editReply(
        binding
          ? this.queuedReply(binding, interaction.user.id, message, sent?.runId)
          : formatQueuedConfirmationMessage(message),
      );
      return;
    }
    await interaction.editReply(
      `📨 Sent to T3 Code thread \`${t3ThreadId}\` (mode: \`${mode}\`${freshContext ? ", fresh context" : ""}).`,
    );
  }

  private async cmdStatus(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const { t3ThreadId, binding } = this.resolveTargetThreadId(interaction);
    if (!t3ThreadId) {
      await interaction.editReply("Run `/status` inside a mapped Discord thread, or pass `thread_id:`.");
      return;
    }

    const [readRes, configRes, pending, linkedPrs] = await Promise.all([
      this.t3.readThread({ threadId: t3ThreadId, view: "messages", limit: 5, environmentId: binding?.environmentId }),
      this.t3.configureThread({ threadId: t3ThreadId, environmentId: binding?.environmentId }).catch(() => ({})),
      this.t3.listPendingRequests(t3ThreadId, binding?.environmentId).catch(() => []),
      this.t3
        .listThreadPullRequests({ threadId: t3ThreadId, environmentId: binding?.environmentId })
        .catch(() => []),
    ]);

    const latestRun = latestThreadRun(readRes);
    const meta = readThreadMeta(readRes);
    const status = latestRun?.status ?? meta.status ?? "unknown";
    const modelSel = (
      configRes as {
        modelSelection?: { instanceId?: string; model?: string; options?: unknown };
      }
    ).modelSelection;

    const modelText = modelSel
      ? `\`${modelSel.instanceId}/${modelSel.model}\`${formatModelOptions(modelSel.options)}`
      : meta.providerInstanceId && meta.model
        ? `\`${meta.providerInstanceId}/${meta.model}\``
        : undefined;

    const prLines =
      linkedPrs.length > 0
        ? [
            `**Linked PRs:** ${linkedPrs
              .slice(0, 5)
              .map((pr) => {
                const label = pr.number ? `#${pr.number}` : pr.title ?? "PR";
                const state = pr.isDraft ? "draft" : pr.state ?? "open";
                return pr.url ? `[${label}](<${pr.url}>) (${state})` : `${label} (${state})`;
              })
              .join(" · ")}`,
          ]
        : [];

    const webUrl = buildT3WebThreadUrl(this.config.t3WebUrl, t3ThreadId, binding?.environmentId);
    const lines = [
      `**Thread:** ${meta.title ?? t3ThreadId}${webUrl ? ` · [Open in T3 Code](<${webUrl}>)` : ""}`,
      `**ID:** \`${t3ThreadId}\``,
      `**Status:** ${formatStatusBadge(status)}`,
      ...(binding?.environmentId
        ? [`**Environment:** \`${binding.environmentLabel ?? binding.environmentId}\``]
        : []),
      ...(binding?.t3ProjectTitle ? [`**Project:** ${binding.t3ProjectTitle}`] : []),
      ...(modelText ? [`**Model:** ${modelText}`] : []),
      ...prLines,
      ...(pending.length > 0 ? [`**Pending questions:** ${pending.length} (use \`/answer\`)`] : []),
      ...(() => {
        const scheduled = binding
          ? this.store.getScheduledResume(binding.discordThreadId)
          : undefined;
        if (!scheduled) return [];
        const runAtMs = Date.parse(scheduled.runAt);
        if (!Number.isFinite(runAtMs)) return [];
        return [
          `**Scheduled resume:** ${formatDiscordTimestamp(runAtMs, "f")} (${formatDiscordTimestamp(runAtMs, "R")})`,
        ];
      })(),
      ...(latestRun?.error ? [`**Last error:** ${latestRun.error.slice(0, 300)}`] : []),
    ];

    await interaction.editReply(lines.join("\n"));
  }

  private async cmdStop(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const { t3ThreadId, binding } = this.resolveTargetThreadId(interaction);
    if (!t3ThreadId) {
      await interaction.editReply("Run `/stop` inside a mapped Discord thread, or pass `thread_id:`.");
      return;
    }

    const reason = interaction.options.getString("reason") ?? "Stopped from Discord";
    const force = interaction.options.getBoolean("force") ?? false;

    if (force) {
      const readRes = await this.t3.readThread({
        threadId: t3ThreadId,
        view: "messages",
        limit: 1,
        environmentId: binding?.environmentId,
      });
      const latestRun = latestThreadRun(readRes);
      const runId = readRes.thread?.activeRunId ?? latestRun?.runId ?? latestRun?.id;
      if (!runId) {
        await interaction.editReply(
          `No active run found to force-stop on thread \`${t3ThreadId}\`.`,
        );
        return;
      }
      await this.t3.forceStopThread(t3ThreadId, runId, binding?.environmentId);
    } else {
      await this.t3.interruptThread(t3ThreadId, reason, binding?.environmentId);
    }

    const tracker = this.stopActiveTurnTracker(t3ThreadId);
    if (binding && interaction.channel?.isThread()) {
      await this.clearStatusMessage(binding, interaction.channel, tracker?.statusMessage);
      await this.syncDiscordThreadName(binding, interaction.channel, { status: "stopped" });
    }
    void this.refreshOpsDashboard(true);
    await interaction.editReply(
      force
        ? `🛑 Sent **force-stop** to T3 Code thread \`${t3ThreadId}\`.`
        : `⛔ Sent interrupt signal to T3 Code thread \`${t3ThreadId}\`. *(If it stays stuck, run \`/stop force:true\`.)*`,
    );
  }

  private async cmdModels(interaction: ChatInputCommandInteraction): Promise<void> {
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    const envInput = interaction.options.getString("environment");
    let provider = interaction.options.getString("provider") ?? undefined;
    const rawModel = interaction.options.getString("model") ?? undefined;
    const decodedModel = rawModel ? decodeModelKey(rawModel) : undefined;
    if (!provider && decodedModel?.providerInstanceId) {
      provider = decodedModel.providerInstanceId;
    }
    const model = decodedModel?.modelId;
    const effort = interaction.options.getString("effort") ?? undefined;

    // Interactive switcher when running `/models` with no args inside a mapped Discord thread!
    if (binding && !provider && !model && !effort && !envInput) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const [providers, configRes] = await Promise.all([
        this.getEnabledProvidersCached(binding.environmentId),
        this.t3
          .configureThread({ threadId: binding.t3ThreadId, environmentId: binding.environmentId })
          .catch(() => ({})),
      ]);
      const catalog = buildModelCatalog(providers);
      const currentCfg = extractModelAndEffortFromConfig(configRes);
      const currentInstanceId = (
        configRes as { modelSelection?: { instanceId?: string } }
      ).modelSelection?.instanceId;
      const initial = resolveInitialSelection({
        catalog,
        explicitProvider: currentInstanceId,
        explicitModel: currentCfg.model ?? binding.currentModel,
        explicitEffort: currentCfg.effort ?? binding.currentEffort,
      });

      this.pruneExpiredDrafts();
      const draft: ModelSwitchDraft = {
        id: crypto.randomBytes(6).toString("hex"),
        userId: interaction.user.id,
        discordThreadId: binding.discordThreadId,
        t3ThreadId: binding.t3ThreadId,
        environmentId: binding.environmentId,
        environmentLabel: binding.environmentLabel,
        providerInstanceId: initial.providerInstanceId,
        model: initial.model,
        effort: initial.effort,
        createdAt: Date.now(),
        catalog,
      };
      this.modelSwitchDrafts.set(draft.id, draft);
      await interaction.editReply(renderModelSwitcher(draft, catalog));
      return;
    }

    await interaction.deferReply();
    const env =
      !envInput && binding?.environmentId
        ? {
            environmentId: binding.environmentId,
            label: binding.environmentLabel ?? binding.environmentId,
            notFound: undefined,
          }
        : await this.resolveEnvironment(envInput, interaction.channel);
    if (env.notFound) {
      await interaction.editReply(
        `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
      );
      return;
    }

    if (model && !provider) {
      const providers = await this.getEnabledProvidersCached(env.environmentId).catch(() => []);
      const found = providers.find((p) => p.models?.some((m) => m.id === model));
      if (found) provider = found.providerInstanceId;
    }

    if (provider && model) {
      if (!binding) {
        await interaction.editReply(
          "To switch models, run `/models provider:<...> model:<...> [effort:<...>]` inside a mapped Discord thread.",
        );
        return;
      }
      const modelOptions = await this.resolveModelOptions(
        provider,
        model,
        effort,
        binding.environmentId,
      );
      await this.t3.configureThread({
        threadId: binding.t3ThreadId,
        providerInstanceId: provider,
        model,
        modelOptions,
        environmentId: binding.environmentId,
      });
      if (interaction.channel?.isThread()) {
        await this.syncDiscordThreadName(binding, interaction.channel, {
          model,
          effort: effort ?? "",
        });
      }
      await interaction.editReply(
        `✅ Updated thread \`${binding.t3ThreadId}\` to \`${provider}/${model}\`${effort ? ` (effort: \`${effort}\`)` : ""}.`,
      );
      return;
    }

    const activeProviders = await this.getEnabledProvidersCached(env.environmentId);
    if (activeProviders.length === 0) {
      await interaction.editReply(`No enabled providers reported by T3 Code on **${env.label}**.`);
      return;
    }

    const sections = activeProviders.map((p) => {
      const modelList = (p.models ?? [])
        .slice(0, 12)
        .map((m) => {
          const effortOpt = m.options?.find((o) =>
            (EFFORT_OPTION_KEYS as readonly string[]).includes(o.id),
          );
          const effortHint = effortOpt?.values?.length
            ? ` — *${effortOpt.id}: ${effortOpt.values.join("/")}*`
            : "";
          return `  • \`${m.id}\`${m.label ? ` (${m.label})` : ""}${m.favorite ? " ⭐" : ""}${effortHint}`;
        })
        .join("\n");
      return `**${p.displayName ?? p.providerInstanceId}** (\`${p.providerInstanceId}\`)\n${modelList}`;
    });

    const header = `**Available T3 Code Providers, Models & Thinking Effort — ${env.label}**\nUse autocomplete on \`/new\` or run \`/models provider:<...> model:<...> effort:<...>\` inside any mapped thread.\n\n`;
    const chunks = chunkMarkdownForDiscord(header + sections.join("\n\n"));
    await interaction.editReply(chunks[0] ?? header);
    for (let i = 1; i < chunks.length; i++) {
      await interaction.followUp(chunks[i]!);
    }
  }

  private async cmdAnswer(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.editReply("Run `/answer` inside a mapped Discord thread.");
      return;
    }

    const responseText = interaction.options.getString("response", true);
    let requestId = interaction.options.getString("request_id")?.trim();
    let questionId = "q0";

    const pending = await this.t3.listPendingRequests(binding.t3ThreadId, binding.environmentId);
    if (!requestId) {
      if (pending.length === 0) {
        await interaction.editReply(
          "No pending user questions found in this thread. (Note: permission approvals must be granted in the T3 Code UI.)",
        );
        return;
      }
      requestId = pending[0]?.requestId ?? pending[0]?.id;
      questionId = pending[0]?.questions?.[0]?.id ?? "q0";
    } else {
      const matched = pending.find((p) => (p.requestId ?? p.id) === requestId);
      questionId = matched?.questions?.[0]?.id ?? "q0";
    }

    if (!requestId) {
      await interaction.editReply("Could not determine pending request ID. Pass `request_id:` explicitly.");
      return;
    }

    await this.t3.respondPendingRequest(
      binding.t3ThreadId,
      requestId,
      { [questionId]: responseText },
      binding.environmentId,
    );
    this.activePendingQuestions.delete(binding.t3ThreadId);
    await this.markThreadEngaged(binding);

    if (interaction.channel?.isThread()) {
      this.startActiveTurnTracker(binding, interaction.channel);
    }
    await interaction.editReply(`✅ Submitted answer for request \`${requestId}\`.`);
  }

  private async cmdUsage(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!this.config.usageEnabled) {
      await interaction.reply({
        content: "`/usage` is experimental and disabled. Set `USAGE_ENABLED=true` to enable it.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferReply();
    const days = interaction.options.getInteger("days") ?? 7;
    const report = await buildUsageReport(days, this.config.timeZone);
    const chunks = chunkMarkdownForDiscord(report);
    await interaction.editReply(chunks[0] ?? report);
    for (let i = 1; i < chunks.length; i++) {
      await interaction.followUp(chunks[i]!);
    }
  }

  private async cmdDone(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!interaction.channel?.isThread()) {
      await interaction.editReply("Run `/done` inside a mapped Discord thread.");
      return;
    }
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.editReply("This Discord thread is not mapped to a T3 Code thread.");
      return;
    }

    const archiveT3 = interaction.options.getBoolean("archive_t3") ?? false;
    const tracker = this.stopActiveTurnTracker(binding.t3ThreadId);
    await this.clearStatusMessage(binding, interaction.channel, tracker?.statusMessage);

    await this.t3.organizeThread({
      threadId: binding.t3ThreadId,
      action: "settle",
      environmentId: binding.environmentId,
    });
    if (archiveT3) {
      await this.t3.organizeThread({
        threadId: binding.t3ThreadId,
        action: "archive",
        environmentId: binding.environmentId,
      });
    }

    await interaction.editReply(
      `✅ ${archiveT3 ? "Settled & archived" : "Settled"} T3 Code thread \`${binding.t3ThreadId}\` and archived this Discord thread.`,
    );
    await interaction.channel.setArchived(true, "Settled via /done").catch(() => undefined);
  }

  private async cmdSecret(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.channel?.isThread()) {
      await interaction.reply({
        content: "Run `/secret` inside a mapped Discord thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.reply({
        content: "This Discord thread is not mapped to a T3 Code thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.showModal(buildSecretModal(binding.discordThreadId));
  }

  private async cmdResume(interaction: ChatInputCommandInteraction): Promise<void> {
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.reply({
        content: "Run `/resume` inside a mapped Discord thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const cancel = interaction.options.getBoolean("cancel") ?? false;
    if (cancel) {
      const removed = await this.store.deleteScheduledResume(binding.discordThreadId);
      await interaction.reply({
        content: removed
          ? "✖️ **Cancelled scheduled auto-resume** for this thread."
          : "No auto-resume is currently scheduled for this thread.",
        ...(removed ? {} : { flags: MessageFlags.Ephemeral }),
      });
      return;
    }

    const whenRaw = interaction.options.getString("when")?.trim();
    const promptRaw = interaction.options.getString("prompt")?.trim();

    if (!whenRaw && !promptRaw) {
      const existing = this.store.getScheduledResume(binding.discordThreadId);
      if (existing) {
        const existingMs = Date.parse(existing.runAt);
        await interaction.reply({
          content: [
            `⏰ **Auto-resume is scheduled** for ${formatDiscordTimestamp(existingMs, "f")} (${formatDiscordTimestamp(existingMs, "R")}).`,
            `> ${existing.prompt.slice(0, 300)}`,
            "-# Pass `when:` to reschedule or click Cancel below.",
          ].join("\n"),
          components: [buildScheduledResumeCancelRow(binding.discordThreadId)],
        });
        return;
      }
    }

    await interaction.deferReply();

    let runAtMs: number | undefined;
    let reason: string | undefined;

    if (!whenRaw || /^(?:auto|reset)$/i.test(whenRaw)) {
      const readRes = await this.t3
        .readThread({
          threadId: binding.t3ThreadId,
          view: "activity",
          limit: 30,
          environmentId: binding.environmentId,
        })
        .catch(() => undefined);
      const limitInfo = detectUsageLimit(readRes);
      if (limitInfo.resetAtMs !== undefined) {
        if (limitInfo.resetAtMs <= Date.now()) {
          await interaction.editReply(
            `✅ The detected ${limitInfo.windowLabel ?? "usage limit"} already reset (${formatDiscordTimestamp(limitInfo.resetAtMs, "R")}). You can reply directly in this thread or run \`/resume when:1m\`.`,
          );
          return;
        }
        runAtMs = limitInfo.resetAtMs + DEFAULT_RESUME_BUFFER_MS;
        reason = limitInfo.windowLabel
          ? `${limitInfo.windowLabel} reset`
          : "usage limit reset";
      } else {
        await interaction.editReply(
          "No upcoming usage-limit reset time was found in this thread's recent activity.\nSpecify a time manually, e.g. `/resume when:4h26m`, `/resume when:30m`, or `/resume when:20:25`.",
        );
        return;
      }
    } else {
      const parsed = parseResumeWhenInput(whenRaw);
      if (!parsed.runAtMs) {
        await interaction.editReply(`⚠️ ${parsed.error ?? "Invalid time."}`);
        return;
      }
      runAtMs = parsed.runAtMs;
      reason = `scheduled (${whenRaw})`;
    }

    const prompt = promptRaw || DEFAULT_AUTO_RESUME_PROMPT;
    await this.store.setScheduledResume({
      discordThreadId: binding.discordThreadId,
      t3ThreadId: binding.t3ThreadId,
      environmentId: binding.environmentId,
      runAt: new Date(runAtMs).toISOString(),
      prompt,
      requestedByUserId: interaction.user.id,
      reason,
    });

    const bufferNote =
      !whenRaw || /^(?:auto|reset)$/i.test(whenRaw) ? " (includes +1m safety buffer)" : "";
    await interaction.editReply({
      content: [
        `⏰ **Auto-resume scheduled** for ${formatDiscordTimestamp(runAtMs, "f")} (${formatDiscordTimestamp(runAtMs, "R")})${bufferNote}.`,
        promptRaw
          ? `> ${promptRaw.slice(0, 300)}`
          : "I'll prompt the agent to check the state of the work (including any stopped subagents) and continue.",
      ].join("\n"),
      components: [buildScheduledResumeCancelRow(binding.discordThreadId)],
    });
  }

  private async cmdQueue(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.channel?.isThread()) {
      await interaction.reply({
        content: "Run `/queue` inside a mapped Discord thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.reply({
        content: "This Discord thread is not mapped to a T3 Code thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const messageText = interaction.options.getString("message")?.trim();
    if (messageText) {
      await interaction.deferReply();
      const outgoing = expandDiscordThreadMentions(messageText, (id) =>
        this.store.getThreadByDiscordId(id),
      );
      const threadChannel = interaction.channel;
      let runId: string | undefined;
      await this.withThreadLock(binding.t3ThreadId, async () => {
        const sent = await this.t3.sendMessage({
          threadId: binding.t3ThreadId,
          message: outgoing,
          mode: "queue",
          environmentId: binding.environmentId,
        });
        runId = sent?.runId;
        await this.markThreadEngaged(binding);
        this.queuedFollowUpThreads.add(binding.t3ThreadId);
        if (!this.activeTurns.has(binding.t3ThreadId)) {
          const statusMsg = await this.createOrReplaceStatusMessage(binding, threadChannel);
          this.startActiveTurnTracker(binding, threadChannel, undefined, statusMsg);
        }
      });
      await interaction.editReply(this.queuedReply(binding, interaction.user.id, messageText, runId));
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const res = await this.t3.manageQueue({
      threadId: binding.t3ThreadId,
      action: "list",
      environmentId: binding.environmentId,
    });
    const rawItems = res.items ?? res.runs ?? res.queuedRuns ?? [];
    if (rawItems.length === 0) {
      await interaction.editReply(
        "📭 No messages are currently queued in this thread.\nUse `/queue message:<...>` to queue a follow-up without steering the active turn.",
      );
      return;
    }

    this.pruneExpiredDrafts();
    const drafts: QueueActionDraft[] = [];
    const lines = rawItems.slice(0, 5).map((item, idx) => {
      const queuedRunId = item.queuedRunId ?? item.runId ?? item.id ?? "";
      const text = (item.text ?? item.message ?? item.prompt ?? item.preview ?? "(queued message)")
        .replace(/\s+/g, " ")
        .trim();
      const preview = text.length > 140 ? `${text.slice(0, 140)}…` : text;
      if (queuedRunId) {
        const draft: QueueActionDraft = {
          id: crypto.randomBytes(6).toString("hex"),
          userId: interaction.user.id,
          discordThreadId: binding.discordThreadId,
          t3ThreadId: binding.t3ThreadId,
          environmentId: binding.environmentId,
          queuedRunId,
          preview,
          createdAt: Date.now(),
        };
        this.queueActionDrafts.set(draft.id, draft);
        drafts.push(draft);
      }
      return `**#${idx + 1}** ${preview}`;
    });

    await interaction.editReply({
      content: `📥 **Queued Messages (${rawItems.length})**\n\n${lines.join("\n")}`,
      components: buildQueueActionRows(drafts),
    });
  }

  /** Confirmation for a queued turn, with Steer/Cancel buttons when T3 returned its run id. */
  private queuedReply(
    binding: ThreadBinding,
    userId: string,
    promptText: string,
    runId: string | undefined,
  ): { content: string; components: ReturnType<typeof buildQueueActionRows> } {
    const content = formatQueuedConfirmationMessage(promptText);
    if (!runId) return { content, components: [] };
    this.pruneExpiredDrafts();
    const flat = promptText.replace(/\s+/g, " ").trim();
    const draft: QueueActionDraft = {
      id: crypto.randomBytes(6).toString("hex"),
      userId,
      discordThreadId: binding.discordThreadId,
      t3ThreadId: binding.t3ThreadId,
      environmentId: binding.environmentId,
      queuedRunId: runId,
      preview: flat.length > 140 ? `${flat.slice(0, 140)}…` : flat,
      createdAt: Date.now(),
    };
    this.queueActionDrafts.set(draft.id, draft);
    return { content, components: buildQueueActionRows([draft]) };
  }

  private async cmdDelete(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.channel?.isThread()) {
      await interaction.reply({
        content: "Run `/delete` inside a mapped Discord thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.reply({
        content: "This Discord thread is not mapped to a T3 Code thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!interaction.channel.manageable) {
      await interaction.reply({
        content:
          "🔴 I can't delete threads here: my role needs the **Manage Threads** permission. Nothing was changed. You can use `/done` instead to archive this thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const tracker = this.stopActiveTurnTracker(binding.t3ThreadId);
    await this.clearStatusMessage(binding, interaction.channel, tracker?.statusMessage);

    // T3 Code MCP does not expose permanent thread deletion; archive it there to hide it from active lists
    await this.t3
      .organizeThread({
        threadId: binding.t3ThreadId,
        action: "archive",
        environmentId: binding.environmentId,
      })
      .catch(() => undefined);

    await this.store.unbindThread(binding.discordThreadId);
    await interaction
      .editReply("🗑️ Archived in T3 Code and deleting this Discord thread…")
      .catch(() => undefined);
    await interaction.channel.delete("Deleted via /delete").catch((err) =>
      interaction
        .editReply(
          `🔴 Archived in T3 Code, but Discord did not delete this thread: ${sanitizeErrorForDiscord(err)}`,
        )
        .catch(() => undefined),
    );
  }

  private async cmdRename(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.channel?.isThread()) {
      await interaction.reply({
        content: "Run `/rename` inside a mapped Discord thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.reply({
        content: "This Discord thread is not mapped to a T3 Code thread.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const requestedTitle = interaction.options.getString("title")?.trim();
    const isRegenerate = !requestedTitle;
    await interaction.deferReply();

    const previousTitle = binding.baseTitle;
    const res = await this.t3.updateThread({
      threadId: binding.t3ThreadId,
      action: isRegenerate ? "regenerate_title" : "rename",
      ...(requestedTitle ? { title: requestedTitle } : {}),
      environmentId: binding.environmentId,
    });

    let resolvedTitle =
      (typeof res.title === "string" && res.title.trim()) ||
      (typeof res.thread?.title === "string" && res.thread.title.trim()) ||
      undefined;

    if (isRegenerate && (!resolvedTitle || resolvedTitle === previousTitle)) {
      for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt > 0) {
          await new Promise((r) => setTimeout(r, 1000));
        }
        const readRes = await this.t3
          .readThread({
            threadId: binding.t3ThreadId,
            view: "messages",
            limit: 1,
            environmentId: binding.environmentId,
          })
          .catch(() => undefined);
        const readTitle = readRes?.thread?.title ?? readRes?.title;
        if (typeof readTitle === "string" && readTitle.trim()) {
          resolvedTitle = readTitle.trim();
          if (resolvedTitle !== previousTitle) {
            break;
          }
        }
      }
    }

    const finalTitle = resolvedTitle ?? requestedTitle;
    if (finalTitle) {
      await this.syncDiscordThreadName(binding, interaction.channel, { title: finalTitle });
    }

    if (isRegenerate) {
      if (finalTitle && finalTitle !== previousTitle) {
        await interaction.editReply(`✨ Regenerated thread title to **${finalTitle}**.`);
      } else if (finalTitle) {
        await interaction.editReply(
          `✨ Regenerated thread title (**${finalTitle}**). If T3 Code updates it asynchronously, the Discord thread name will sync automatically.`,
        );
      } else {
        await interaction.editReply(
          "✨ Requested title regeneration from T3 Code. The Discord thread name will sync automatically once updated.",
        );
      }
    } else {
      await interaction.editReply(`✏️ Renamed thread to **${finalTitle}**.`);
    }
  }

  // --- OPS Dashboard, Inbox Alerts, and /sync ---

  private async postOpsInboxAlert(alert: OpsInboxAlert): Promise<void> {
    const ops = this.store.getOpsChannels();
    if (!ops?.inboxChannelId || !this.client.isReady()) return;
    try {
      const ch = await this.client.channels.fetch(ops.inboxChannelId).catch(() => null);
      if (!ch || ch.type !== ChannelType.GuildText) return;
      const silent = shouldSuppressOpsInboxNotification(alert);
      const content = formatOpsInboxAlert(alert);

      if (alert.discordThreadId) {
        const binding = this.store.getThreadByDiscordId(alert.discordThreadId);
        if (binding?.inboxMessageId) {
          const existingMsg = await ch.messages.fetch(binding.inboxMessageId).catch(() => null);
          if (existingMsg) {
            await existingMsg.edit({
              content,
              ...(silent ? { allowedMentions: { parse: [] } } : {}),
            });
            return;
          }
        }
      }

      const sent = await ch.send({
        content,
        ...(silent
          ? {
              flags: MessageFlags.SuppressNotifications,
              allowedMentions: { parse: [] },
            }
          : {}),
      });

      if (alert.discordThreadId && sent?.id) {
        await this.store.setInboxMessageId(alert.discordThreadId, sent.id);
      }
    } catch (err) {
      this.logger.debug("Failed to post OPS inbox alert", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async refreshOpsDashboard(force = false): Promise<void> {
    const ops = this.store.getOpsChannels();
    if (!ops?.dashboardChannelId || !this.client.isReady()) return;
    if (this.dashboardRefreshInFlight) return;
    const now = Date.now();
    if (!force && now - this.lastDashboardRefreshAt < 30_000) return;

    this.dashboardRefreshInFlight = true;
    try {
      const ch = await this.client.channels.fetch(ops.dashboardChannelId).catch(() => null);
      if (!ch || ch.type !== ChannelType.GuildText) return;

      const { links } = await this.t3.listEnvironmentLinks().catch(() => ({ links: [] as T3EnvironmentLink[] }));
      const localRead = await this.t3.readEnvironment().catch(() => undefined);

      const envStatuses: OpsEnvironmentStatus[] = [
        {
          label: localEnvHeading(this.config.localEnvLabel),
          isLocal: true,
          reachable: Boolean(localRead),
          statusText: localRead ? "online" : "degraded",
          read: localRead,
        },
      ];

      await Promise.all(
        links.map(async (link) => {
          const { reachable, statusText } = normalizeEnvLinkStatus(link);
          const prevReachable = this.lastKnownEnvReachable.get(link.environmentId);
          this.lastKnownEnvReachable.set(link.environmentId, reachable);

          if (prevReachable === true && !reachable) {
            void this.postOpsInboxAlert({
              kind: "env_down",
              title: `Environment "${link.label}" went unreachable`,
              detail: link.lastError ?? statusText,
              environmentLabel: link.label,
            });
          } else if (prevReachable === false && reachable) {
            void this.postOpsInboxAlert({
              kind: "env_up",
              title: `Environment "${link.label}" is back online`,
              environmentLabel: link.label,
            });
          }

          const read = reachable
            ? await this.t3.readEnvironment(link.environmentId).catch(() => undefined)
            : undefined;
          envStatuses.push({
            label: link.label,
            reachable,
            statusText,
            read,
          });
        }),
      );

      let usageLimitLines = this.cachedUsageLimits?.lines;
      // Reads local credential files, so it stays behind the same opt-in as /usage.
      if (
        this.config.usageEnabled &&
        (!this.cachedUsageLimits || Date.now() - this.cachedUsageLimits.fetchedAt >= 120_000)
      ) {
        const freshLimits = await fetchLiveUsageLimitLines(this.config.timeZone).catch(() => []);
        if (freshLimits.length > 0 || !this.cachedUsageLimits) {
          this.cachedUsageLimits = { fetchedAt: Date.now(), lines: freshLimits };
          usageLimitLines = freshLimits;
        }
      }

      const { embed, fingerprint } = buildOpsDashboardEmbed({
        environments: envStatuses,
        threads: this.store.listThreadBindings(),
        activeT3ThreadIds: new Set(this.activeTurns.keys()),
        usageLimitLines,
        localEnvTag: localEnvTag(this.config.localEnvLabel),
      });

      this.lastDashboardRefreshAt = Date.now();
      if (!force && fingerprint === this.lastDashboardFingerprint && ops.dashboardMessageId) {
        return;
      }

      const payload = {
        embeds: [embed],
        components: [buildDashboardRefreshRow()],
      };

      let updated = false;
      if (ops.dashboardMessageId) {
        const existingMsg = await ch.messages.fetch(ops.dashboardMessageId).catch(() => null);
        if (existingMsg) {
          await existingMsg.edit(payload);
          updated = true;
        }
      }
      if (!updated) {
        const createdMsg = await ch.send(payload);
        await createdMsg.pin().catch(() => undefined);
        await this.store.setOpsChannels({ dashboardMessageId: createdMsg.id });
      }
      this.lastDashboardFingerprint = fingerprint;
    } catch (err) {
      this.logger.debug("Failed to refresh OPS dashboard", {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.dashboardRefreshInFlight = false;
    }
  }

  private async cmdOps(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const dashboard = interaction.options.getChannel("dashboard");
    const inbox = interaction.options.getChannel("inbox");

    if (!dashboard && !inbox) {
      const current = this.store.getOpsChannels();
      await interaction.editReply(
        [
          "📡 **OPS Channels Configuration**",
          `• Dashboard: ${current?.dashboardChannelId ? `<#${current.dashboardChannelId}>` : "_not set_"}`,
          `• Inbox: ${current?.inboxChannelId ? `<#${current.inboxChannelId}>` : "_not set_"}`,
          "",
          "Pass `dashboard:` and/or `inbox:` to update.",
        ].join("\n"),
      );
      return;
    }

    const updated = await this.store.setOpsChannels({
      ...(dashboard ? { dashboardChannelId: dashboard.id, dashboardMessageId: undefined } : {}),
      ...(inbox ? { inboxChannelId: inbox.id } : {}),
    });

    if (dashboard) {
      this.lastDashboardFingerprint = "";
      await this.refreshOpsDashboard(true);
    }

    await interaction.editReply(
      [
        "✅ **Updated OPS channels:**",
        `• Dashboard: ${updated.dashboardChannelId ? `<#${updated.dashboardChannelId}>` : "_not set_"}`,
        `• Inbox: ${updated.inboxChannelId ? `<#${updated.inboxChannelId}>` : "_not set_"}`,
      ].join("\n"),
    );
  }

  private async cmdSync(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const guild = interaction.guild;
    if (!guild) {
      await interaction.editReply("Run `/sync` inside your Discord server.");
      return;
    }

    const envInput = interaction.options.getString("environment");
    const useForum = interaction.options.getBoolean("forum") ?? false;

    const boundCategories = this.store.listCategoryEnvironments();
    if (boundCategories.length === 0) {
      await interaction.editReply(
        "No Discord categories are bound to T3 Code environments yet. Bind a category first with `/bind environment:<env> category:true`.",
      );
      return;
    }

    let targets = boundCategories;
    if (envInput) {
      const resolved = await this.resolveEnvironment(envInput, interaction.channel);
      if (resolved.notFound) {
        await interaction.editReply(
          `Environment \`${resolved.notFound}\` not found. Run \`/envs\` to see linked environments.`,
        );
        return;
      }
      targets = boundCategories.filter(
        (c) => (c.environmentId ?? "") === (resolved.environmentId ?? ""),
      );
      if (targets.length === 0) {
        await interaction.editReply(
          `No Discord category is bound to **${resolved.label}**. Bind one with \`/bind environment:${resolved.label} category:true\`.`,
        );
        return;
      }
    }

    const createdLines: string[] = [];
    const skippedCounts: string[] = [];
    const errors: string[] = [];
    const existingBindings = this.store.listChannelProjects();

    for (const cat of targets) {
      try {
        const projects = await this.t3.listProjects(cat.environmentId);
        const activeProjects = projects.filter((p) => !p.archived);
        let alreadyBound = 0;

        for (const proj of activeProjects) {
          const isBound = existingBindings.some(
            (b) =>
              b.t3ProjectId === proj.id &&
              (b.environmentId ?? "") === (cat.environmentId ?? ""),
          );
          if (isBound) {
            alreadyBound += 1;
            continue;
          }

          const channelName = formatProjectChannelName(proj.title);
          const topic = `${cat.environmentLabel} • ${proj.title} project threads & tasks.`;
          const createdChannel = await guild.channels.create({
            name: channelName,
            type: useForum ? ChannelType.GuildForum : ChannelType.GuildText,
            parent: cat.discordCategoryId,
            topic,
            reason: `Synced T3 Code project "${proj.title}" (${cat.environmentLabel})`,
          });

          const newBinding = await this.store.setChannelProject(
            createdChannel.id,
            proj.id,
            proj.title,
            cat.environmentId,
            cat.environmentLabel,
          );
          existingBindings.push(newBinding);
          createdLines.push(
            `• <#${createdChannel.id}> → **${proj.title}** (\`${cat.environmentLabel}\`${useForum ? ", Forum" : ""})`,
          );
        }

        skippedCounts.push(`**${cat.environmentLabel}**: ${alreadyBound} already bound`);
      } catch (err) {
        errors.push(`• **${cat.environmentLabel}**: ${sanitizeErrorForDiscord(err)}`);
      }
    }

    const parts: string[] = [];
    if (createdLines.length > 0) {
      parts.push(`✅ **Created & bound ${createdLines.length} new project channel(s):**\n${createdLines.join("\n")}`);
    } else {
      parts.push("✅ **All T3 Code projects are already synced to Discord channels.**");
    }
    if (skippedCounts.length > 0) {
      parts.push(`📊 ${skippedCounts.join(" · ")}`);
    }
    if (errors.length > 0) {
      parts.push(`⚠️ **Errors:**\n${errors.join("\n")}`);
    }

    await interaction.editReply(parts.join("\n\n"));
  }

  private async trySendDiscordAttachmentsNatively(
    t3ThreadId: string,
    message: Message,
    text?: string,
    attachmentsOverride?: readonly IncomingDiscordAttachment[],
  ): Promise<boolean> {
    const attachments = (
      attachmentsOverride ?? Array.from(message.attachments.values())
    ).slice(0, 8);
    if (attachments.length === 0) return false;

    const IMAGE_MIMES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);
    const uploaded: Array<{
      type: "image" | "file";
      id: string;
      name: string;
      mimeType: string;
      sizeBytes: number;
    }> = [];

    try {
      for (const att of attachments) {
        const res = await fetch(att.url);
        if (!res.ok) throw new Error(`Discord CDN HTTP ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength === 0) continue;

        const rawMime = (att.contentType ?? res.headers.get("content-type") ?? "application/octet-stream")
          .split(";")[0]!
          .trim()
          .toLowerCase();
        const isImage = IMAGE_MIMES.has(rawMime);
        const maxBytes = isImage ? 10_485_760 : 52_428_800;
        if (bytes.byteLength > maxBytes) {
          throw new Error(`Attachment ${att.name ?? "file"} exceeds T3 size limit`);
        }

        const prepared = await this.t3.prepareAttachmentUpload({
          type: isImage ? "image" : "file",
          name: (att.name ?? "attachment").slice(0, 120),
          mimeType: rawMime,
          sizeBytes: bytes.byteLength,
        });
        await this.t3.uploadAttachmentBytes(prepared, bytes);
        uploaded.push({
          type: prepared.type,
          id: prepared.id,
          name: prepared.name,
          mimeType: prepared.mimeType,
          sizeBytes: prepared.sizeBytes,
        });
      }

      if (uploaded.length === 0) return false;
      await this.t3.sendAttachments({
        threadId: t3ThreadId,
        message: text,
        attachments: uploaded,
      });
      return true;
    } catch (err) {
      this.logger.warn("Native T3 attachment upload failed; falling back to local download", {
        t3ThreadId,
        error: err instanceof Error ? err.message : String(err),
      });
      for (const item of uploaded) {
        await this.t3.discardAttachment(item.id);
      }
      return false;
    }
  }

  private async cmdFork(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.editReply("Run `/fork` inside a mapped Discord thread.");
      return;
    }
    const parentChannel = interaction.channel?.isThread() ? interaction.channel.parent : undefined;
    if (!isProjectChannel(parentChannel)) {
      await interaction.editReply("Could not locate the parent project channel to attach the forked thread.");
      return;
    }

    const customTitle = interaction.options.getString("title")?.trim() || undefined;
    const runId = interaction.options.getString("run_id")?.trim() || undefined;

    const forked = await this.t3.forkThread({
      threadId: binding.t3ThreadId,
      title: customTitle,
      runId,
      environmentId: binding.environmentId,
    });
    if (!forked.threadId) {
      await interaction.editReply("🔴 T3 Code did not return a forked thread ID.");
      return;
    }

    const attachReply = await this.attachThreadToChannel(
      parentChannel,
      forked.threadId,
      interaction.user.id,
      binding.environmentId,
      binding.environmentLabel,
    );
    await interaction.editReply(`🍴 **Forked thread:** ${attachReply}`);
  }

  private async cmdSchedules(interaction: ChatInputCommandInteraction): Promise<void> {
    const sub = interaction.options.getSubcommand();
    const envInput = interaction.options.getString("environment");
    const env = await this.resolveEnvironment(envInput, interaction.channel);
    if (env.notFound) {
      await interaction.reply({
        content: `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (sub === "list") {
      const projectInput = interaction.options.getString("project");
      let projectId: string | undefined;
      if (projectInput && projectInput.trim().toLowerCase() !== "all") {
        const resolved = await this.resolveProject(projectInput, env.environmentId);
        if (!resolved) {
          await interaction.editReply(`Project \`${projectInput}\` not found on **${env.label}**.`);
          return;
        }
        projectId = resolved.id;
      }

      const tasks = await this.t3.listScheduledTasks({
        projectId,
        environmentId: env.environmentId,
      });
      if (tasks.length === 0) {
        await interaction.editReply(`No scheduled tasks found on **${env.label}**.`);
        return;
      }

      const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const formatSched = (s?: {
        type?: string;
        everyMs?: number;
        timeOfDay?: string;
        weekdays?: number[];
        runAt?: string;
      }): string => {
        if (!s?.type) return "custom";
        if (s.type === "interval" && s.everyMs) {
          const mins = Math.round(s.everyMs / 60_000);
          return mins >= 60 && mins % 60 === 0 ? `every ${mins / 60}h` : `every ${mins}m`;
        }
        if (s.type === "fixed_time") {
          const days =
            s.weekdays && s.weekdays.length > 0
              ? ` (${s.weekdays.map((d) => WEEKDAYS[d] ?? String(d)).join("/")})`
              : " (daily)";
          return `${s.timeOfDay ?? ""}${days}`;
        }
        if (s.type === "once" && s.runAt) {
          const ts = Math.floor(new Date(s.runAt).getTime() / 1000);
          return Number.isFinite(ts) ? `once <t:${ts}:R>` : `once ${s.runAt}`;
        }
        return s.type;
      };

      this.pruneExpiredDrafts();
      const drafts: ScheduleActionDraft[] = [];
      const lines = tasks.slice(0, 15).map((t, idx) => {
        const badge = t.enabled ? "🟢" : "⏸️";
        const sched = formatSched(t.schedule);
        const last = t.lastRunStatus ? ` · last: \`${t.lastRunStatus}\`` : "";
        const nextTs = t.nextRunAt ? Math.floor(new Date(t.nextRunAt).getTime() / 1000) : NaN;
        const nextPart = Number.isFinite(nextTs) ? ` · next: <t:${nextTs}:R>` : "";
        if (idx < 5) {
          const draft: ScheduleActionDraft = {
            id: crypto.randomBytes(6).toString("hex"),
            userId: interaction.user.id,
            scheduledTaskId: t.scheduledTaskId,
            title: t.title ?? t.scheduledTaskId,
            enabled: t.enabled,
            environmentId: env.environmentId,
            environmentLabel: env.label,
            createdAt: Date.now(),
          };
          this.scheduleActionDrafts.set(draft.id, draft);
          drafts.push(draft);
        }
        return `${idx + 1}. ${badge} **${t.title ?? t.scheduledTaskId}**\n   ${sched}${nextPart}${last}`;
      });

      const header = `⏰ **Scheduled Tasks — ${env.label}** (${tasks.length})\n\n`;
      const rows = buildScheduleActionRows(drafts);
      await interaction.editReply({
        content: (header + lines.join("\n")).slice(0, 1990),
        components: rows,
      });
      return;
    }

    const rawTaskId = interaction.options.getString("task", true).trim();
    const taskId = this.resolveThreadIdFromDiscord(rawTaskId);

    if (sub === "run") {
      const res = await this.t3.runScheduledTaskNow(taskId, env.environmentId);
      const startedThreadId = res.threadId ?? res.thread?.threadId ?? res.thread?.id;
      await interaction.editReply(
        startedThreadId
          ? `▶️ Triggered scheduled task on **${env.label}** → thread \`${startedThreadId}\`.`
          : `▶️ Triggered scheduled task \`${taskId}\` on **${env.label}**.`,
      );
      return;
    }

    if (sub === "toggle") {
      const enabled = interaction.options.getBoolean("enabled", true);
      await this.t3.toggleScheduledTask({
        scheduledTaskId: taskId,
        enabled,
        environmentId: env.environmentId,
      });
      await interaction.editReply(
        `${enabled ? "🔁 Resumed" : "⏸️ Paused"} scheduled task \`${taskId}\` on **${env.label}**.`,
      );
      return;
    }

    if (sub === "delete") {
      await this.t3.deleteScheduledTask(taskId, env.environmentId);
      await interaction.editReply(
        `🗑️ Deleted scheduled task \`${taskId}\` on **${env.label}**.`,
      );
      return;
    }
  }

  private async handleMergeButton(interaction: ButtonInteraction): Promise<void> {
    this.pruneExpiredDrafts();
    const draft = this.prMergeDrafts.get(
      interaction.customId.slice(interaction.customId.indexOf(":") + 1),
    );
    if (!draft || draft.userId !== interaction.user.id) {
      await interaction.update({
        content: "⏱️ This merge request expired. Run `/pr merge` again.",
        components: [],
      });
      return;
    }
    this.prMergeDrafts.delete(draft.id); // One click only
    const name = pullRequestName(draft);
    if (interaction.customId.startsWith(PICKER_CUSTOM_ID_PREFIX.prMergeCancel)) {
      await interaction.update({ content: `✖️ Did not merge ${name}.`, components: [] });
      return;
    }
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.update({ content: "This thread is no longer linked.", components: [] });
      return;
    }
    await interaction.update({
      content: `🔀 Asked the agent to merge ${name}.`,
      components: [],
    });
    try {
      await this.askAgent(binding, interaction.channel, buildMergeRequest(draft, draft.method));
    } catch (err) {
      await interaction.editReply(
        `🔴 Could not ask the agent to merge ${name}: ${sanitizeErrorForDiscord(err)}`,
      );
    }
  }

  /** Sends the thread's agent a request the bot cannot carry out itself. */
  private async askAgent(
    binding: ThreadBinding,
    channel: ChatInputCommandInteraction["channel"] | ButtonInteraction["channel"],
    message: string,
  ): Promise<void> {
    await this.withThreadLock(binding.t3ThreadId, async () => {
      await this.sendUserMessage({
        threadId: binding.t3ThreadId,
        message,
        mode: "auto",
        environmentId: binding.environmentId,
      });
      await this.markThreadEngaged(binding);
      if (channel?.isThread()) {
        const statusMsg = await this.createOrReplaceStatusMessage(binding, channel);
        this.startActiveTurnTracker(binding, channel, undefined, statusMsg);
      }
    });
  }

  /**
   * T3 Code offers its pull request and CI tools only to agents inside a thread, so the bot lists
   * the linked PRs itself and passes everything else to the thread's agent.
   */
  private async cmdPr(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const sub = interaction.options.getSubcommand();
    const binding = this.store.getThreadByDiscordId(interaction.channelId);
    if (!binding) {
      await interaction.editReply("Run `/pr` inside a Discord thread linked to a T3 Code thread.");
      return;
    }
    const linkedPrs = await this.t3.listThreadPullRequests({
      threadId: binding.t3ThreadId,
      environmentId: binding.environmentId,
    });

    if (sub === "status") {
      const lines = linkedPrs.slice(0, 10).map((pr) => {
        const label = `${pr.number ? `#${pr.number} ` : ""}${pr.title ?? "Pull Request"}`;
        return `• ${pr.url ? `[${label}](<${pr.url}>)` : label} — \`${pr.isDraft ? "draft" : pr.state ?? "open"}\``;
      });
      await interaction.editReply(
        lines.length > 0
          ? ["**Linked pull requests:**", ...lines].join("\n").slice(0, 1990)
          : "No pull requests are linked to this thread.",
      );
      return;
    }

    const target = pickPullRequest(linkedPrs, {
      number: interaction.options.getInteger("number") ?? undefined,
      repository: interaction.options.getString("repository")?.trim() || undefined,
    });
    if (typeof target === "string") {
      await interaction.editReply(target);
      return;
    }

    if (sub === "merge") {
      const blocker = mergeBlocker(target);
      if (blocker) {
        await interaction.editReply(`Can't merge ${pullRequestName(target)}: ${blocker}.`);
        return;
      }
      const method = (interaction.options.getString("method") as MergeMethod | null) ?? undefined;
      this.pruneExpiredDrafts();
      const draft: PrMergeDraft = {
        ...target,
        id: crypto.randomBytes(6).toString("hex"),
        userId: interaction.user.id,
        method,
        createdAt: Date.now(),
      };
      this.prMergeDrafts.set(draft.id, draft);
      await interaction.editReply({
        content: formatMergeConfirmation(target, method),
        components: [buildMergeRow(draft.id)],
        allowedMentions: { parse: [] },
      });
      return;
    }

    const check = interaction.options.getString("check")?.trim() || undefined;
    await this.askAgent(
      binding,
      interaction.channel,
      sub === "logs" ? buildLogsRequest(target, check) : buildRerunRequest(target, check),
    );
    await interaction.editReply(
      `${sub === "logs" ? "📋 Asked the agent for the CI logs of" : "🔄 Asked the agent to re-run CI for"} ${pullRequestName(target)}.`,
    );
  }

  private async cmdUpdate(interaction: ChatInputCommandInteraction): Promise<void> {
    const command = this.config.updateCommand;
    if (!command) {
      await interaction.reply({ content: "Set `UPDATE_COMMAND` to use /update.", flags: MessageFlags.Ephemeral });
      return;
    }
    if (!interaction.options.getBoolean("check")) {
      await interaction.reply({ content: UPDATE_CONFIRMATION, components: [buildUpdateRow()] });
      return;
    }
    await interaction.deferReply();
    await interaction.editReply(formatUpdateReport("Current versions", await runUpdateCommand(command, ["check"])));
  }

  private async handleUpdateButton(interaction: ButtonInteraction): Promise<void> {
    const command = this.config.updateCommand;
    if (interaction.customId.endsWith("cancel") || !command) {
      await interaction.update({ content: "✖️ Did not update.", components: [] });
      return;
    }
    if (this.updateRunning) {
      await interaction.update({ content: "An update is already running.", components: [] });
      return;
    }
    this.updateRunning = true;
    try {
      await interaction.update({ content: "⏳ Updating. This takes a few minutes.", components: [] });
      const result = await runUpdateCommand(command);
      // Edit the message itself: the interaction token expires after 15 minutes.
      await interaction.message.edit(formatUpdateReport("Updated", result));
    } finally {
      this.updateRunning = false;
    }
  }

  private async cmdProject(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();
    const sub = interaction.options.getSubcommand();
    const envInput = interaction.options.getString("environment");
    const env = await this.resolveEnvironment(envInput, interaction.channel);
    if (env.notFound) {
      await interaction.editReply(
        `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
      );
      return;
    }

    const createChannel = interaction.options.getBoolean("create_channel") ?? true;
    let projectId: string | undefined;
    let projectTitle: string;
    let workspaceRoot: string | undefined;

    if (sub === "create") {
      projectTitle = interaction.options.getString("title", true).trim();
      workspaceRoot = interaction.options.getString("workspace_root")?.trim() || undefined;
      const createDir =
        interaction.options.getBoolean("create_dir") ?? (workspaceRoot ? true : undefined);

      const created = await this.t3.createProject({
        title: projectTitle,
        workspaceRoot,
        createWorkspaceRootIfMissing: createDir,
        environmentId: env.environmentId,
      });
      projectId = created.project?.id ?? created.id;
      projectTitle = created.project?.title ?? created.title ?? projectTitle;
      workspaceRoot = created.project?.workspaceRoot ?? created.workspaceRoot ?? workspaceRoot;
    } else {
      const repoInput = interaction.options.getString("repo", true).trim();
      const destinationPath = interaction.options.getString("destination_path", true).trim();
      const protocol =
        (interaction.options.getString("protocol") as "auto" | "ssh" | "https" | null) ?? "auto";
      const isUrl =
        repoInput.startsWith("http://") ||
        repoInput.startsWith("https://") ||
        repoInput.startsWith("git@") ||
        repoInput.startsWith("ssh://");

      const derivedName =
        repoInput
          .replace(/\.git$/i, "")
          .split(/[/:]/)
          .filter(Boolean)
          .pop() ?? "project";
      projectTitle = interaction.options.getString("title")?.trim() || derivedName;

      await this.t3.cloneProject({
        ...(isUrl ? { remoteUrl: repoInput } : { repository: repoInput }),
        destinationPath,
        protocol,
        environmentId: env.environmentId,
      });

      const created = await this.t3.createProject({
        title: projectTitle,
        workspaceRoot: destinationPath,
        createWorkspaceRootIfMissing: false,
        environmentId: env.environmentId,
      });
      projectId = created.project?.id ?? created.id;
      projectTitle = created.project?.title ?? created.title ?? projectTitle;
      workspaceRoot = created.project?.workspaceRoot ?? created.workspaceRoot ?? destinationPath;
    }

    // Bust project cache for this environment
    this.projectCache.delete(env.environmentId ?? "__local__");

    let channelNote = "";
    if (createChannel && projectId && interaction.guild) {
      const catBinding = this.store
        .listCategoryEnvironments()
        .find((c) => (c.environmentId ?? "") === (env.environmentId ?? ""));
      const parentCategoryId =
        catBinding?.discordCategoryId ??
        (interaction.channel && "parentId" in interaction.channel
          ? interaction.channel.parentId ?? undefined
          : undefined);
      if (parentCategoryId) {
        try {
          const createdCh = await interaction.guild.channels.create({
            name: formatProjectChannelName(projectTitle),
            type: ChannelType.GuildText,
            parent: parentCategoryId,
            topic: `${env.label} • ${projectTitle} project threads & tasks.`,
            reason: `Created T3 Code project "${projectTitle}" (${env.label})`,
          });
          await this.store.setChannelProject(
            createdCh.id,
            projectId,
            projectTitle,
            env.environmentId,
            env.label,
          );
          channelNote = `\n📢 Created & bound <#${createdCh.id}>`;
        } catch (err) {
          channelNote = `\n⚠️ Project created, but Discord channel creation failed: ${sanitizeErrorForDiscord(err)}`;
        }
      }
    }

    const actionWord = sub === "clone" ? "Cloned & registered" : "Created";
    const pathPart = workspaceRoot ? `\n📁 \`${workspaceRoot}\`` : "";
    const idPart = projectId ? ` (\`${projectId}\`)` : "";
    await interaction.editReply(
      `✅ ${actionWord} **${projectTitle}**${idPart} on **${env.label}**${pathPart}${channelNote}`,
    );
  }

  private async cmdMcps(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const envInput = interaction.options.getString("environment")?.trim();
    const projectInput = interaction.options.getString("project")?.trim();

    const formatServerEntry = (name: string, cfg: Record<string, unknown>): string => {
      const enabled = cfg.enabled === false ? "⏸️ " : "🟢 ";
      const target =
        typeof cfg.url === "string"
          ? cfg.url
          : typeof cfg.command === "string"
            ? [cfg.command, ...(Array.isArray(cfg.args) ? cfg.args.map(String) : [])].join(" ")
            : "configured";
      return `  • ${enabled}**${name}** — \`${target.slice(0, 90)}\``;
    };

    if (envInput?.toLowerCase() === "all" && !projectInput) {
      const linksRes = await this.t3.listEnvironmentLinks();
      const targets: Array<{ label: string; environmentId?: string; reachable: boolean }> = [
        { label: localEnvLabel(this.config.localEnvLabel), environmentId: undefined, reachable: true },
        ...linksRes.links.map((l) => ({
          label: l.label,
          environmentId: l.environmentId,
          reachable: l.status === "reachable",
        })),
      ];

      const results = await Promise.all(
        targets.map(async (t) => {
          if (!t.reachable) return { label: t.label, error: "unreachable" };
          try {
            const res = await this.t3.readMcpServers({ environmentId: t.environmentId });
            return { label: t.label, servers: res.servers };
          } catch (err) {
            return { label: t.label, error: sanitizeErrorForDiscord(err) };
          }
        }),
      );

      const sections = results.map((r) => {
        if ("error" in r && r.error) {
          return `**${r.label}** — 🔴 ${r.error}`;
        }
        const entries = Object.entries(r.servers ?? {});
        if (entries.length === 0) {
          return `**${r.label}** — *(no extra MCP servers configured)*`;
        }
        return `**${r.label}** (${entries.length}):\n${entries.map(([n, c]) => formatServerEntry(n, c)).join("\n")}`;
      });
      await interaction.editReply(`🔌 **MCP Servers Across Environments**\n\n${sections.join("\n\n")}`.slice(0, 1990));
      return;
    }

    const env = await this.resolveEnvironment(envInput, interaction.channel);
    if (env.notFound) {
      await interaction.editReply(
        `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
      );
      return;
    }

    let projectId: string | undefined;
    let scopeLabel = env.label;
    if (projectInput) {
      const proj = await this.resolveProject(projectInput, env.environmentId);
      if (!proj) {
        await interaction.editReply(`Project \`${projectInput}\` not found on **${env.label}**.`);
        return;
      }
      projectId = proj.id;
      scopeLabel = `${env.label} · ${proj.title}`;
    }

    const res = await this.t3.readMcpServers({
      projectId,
      environmentId: env.environmentId,
    });
    const entries = Object.entries(res.servers ?? {});
    if (entries.length === 0) {
      await interaction.editReply(
        `🔌 No extra MCP servers configured on **${scopeLabel}**.\n*(Tip: pass \`environment:all\` to compare across all machines.)*`,
      );
      return;
    }

    const lines = entries.map(([name, cfg]) => formatServerEntry(name, cfg));
    await interaction.editReply(
      `🔌 **MCP Servers — ${scopeLabel}** (${entries.length})\n\n${lines.join("\n")}`.slice(0, 1990),
    );
  }

  private async resolveLocalWorkspaceRoot(
    channel: unknown,
    binding?: ThreadBinding,
  ): Promise<string | undefined> {
    if (binding?.environmentId) return undefined;
    const { textChannelId } = this.getChannelContext(channel as TextChannel | ThreadChannel | null);
    const channelBound = textChannelId ? this.store.getChannelProject(textChannelId) : undefined;
    if (channelBound?.environmentId) return undefined;

    const projectId = binding?.t3ProjectId ?? channelBound?.t3ProjectId;
    if (!projectId) return undefined;

    const projects = await this.getProjectsCached(undefined).catch(() => []);
    const found = projects.find((p) => p.id === projectId);
    if (found?.workspaceRoot) return found.workspaceRoot;

    const detailed = await this.t3.readProject(projectId).catch(() => undefined);
    return detailed?.workspaceRoot;
  }

  private async cmdCustomSlash(interaction: ChatInputCommandInteraction): Promise<void> {
    const rawName = interaction.options.getString("name", true).trim();
    const args = interaction.options.getString("args")?.trim() || undefined;
    const launchNow = interaction.options.getBoolean("launch_now") ?? false;

    const binding = this.store.getThreadByDiscordId(interaction.channelId);

    // Case 1: Inside an existing mapped Discord thread -> run directly in that thread!
    if (binding) {
      await interaction.deferReply();
      const workspaceRoot = !binding.environmentId
        ? await this.resolveLocalWorkspaceRoot(interaction.channel, binding)
        : undefined;
      const resolved = resolveExplicitSlashCommand(rawName, args, workspaceRoot);

      await this.withThreadLock(binding.t3ThreadId, async () => {
        await this.sendUserMessage({
          threadId: binding.t3ThreadId,
          message: resolved.prompt,
          mode: "auto",
          environmentId: binding.environmentId,
        });
        await this.markThreadEngaged(binding);
        if (interaction.channel?.isThread()) {
          const statusMsg = await this.createOrReplaceStatusMessage(binding, interaction.channel);
          this.startActiveTurnTracker(binding, interaction.channel, undefined, statusMsg);
        }
      });

      const argPart = resolved.args ? ` ${resolved.args}` : "";
      const note = resolved.expanded ? " *(expanded custom command)*" : "";
      await interaction.editReply(`⚡ Sent \`/${resolved.commandName}${argPart}\`${note} to this thread.`);
      return;
    }

    // Case 2: In a project channel / forum -> open picker pre-filled with the command (or launch immediately)
    const channel = await this.resolveTargetTextChannel(interaction.channel);
    if (!channel) {
      await interaction.reply({
        content: "Run `/cmd` inside a mapped Discord thread or a bound project channel.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: launchNow ? undefined : MessageFlags.Ephemeral });

    const bound = this.store.getChannelProject(channel.id);
    const env = await this.resolveEnvironment(bound?.environmentId, channel);
    if (env.notFound) {
      await interaction.editReply(
        `Environment \`${env.notFound}\` not found. Run \`/envs\` to see linked environments.`,
      );
      return;
    }

    const [providers, projects] = await Promise.all([
      this.getEnabledProvidersCached(env.environmentId).catch(() => []),
      this.getProjectsCached(env.environmentId).catch(() => []),
    ]);
    const resolvedProject = bound?.t3ProjectId
      ? projects.find((p) => p.id === bound.t3ProjectId)
      : undefined;
    const projectId = resolvedProject?.id ?? bound?.t3ProjectId;
    const projectTitle = resolvedProject?.title ?? bound?.t3ProjectTitle ?? "Scratch (no project)";
    const localWorkspaceRoot = !env.environmentId ? resolvedProject?.workspaceRoot : undefined;
    const resolved = resolveExplicitSlashCommand(rawName, args, localWorkspaceRoot);

    const catalog = buildModelCatalog(providers);
    const userPref = this.store.getUserPreference(interaction.user.id);
    const initial = resolveInitialSelection({
      catalog,
      userPreference: userPref,
      project: resolvedProject,
    });

    if (launchNow) {
      const result = await this.launchNewThreadSession({
        channel,
        userId: interaction.user.id,
        prompt: resolved.prompt,
        projectId,
        projectTitle,
        environmentId: env.environmentId,
        environmentLabel: env.environmentId ? env.label : undefined,
        provider: initial.providerInstanceId,
        model: initial.model,
        effort: initial.effort,
        interactionMode: userPref?.interactionMode ?? "default",
      });
      await interaction.editReply(
        `⚡ Started <#${result.discordThreadId}> with \`/${resolved.commandName}${resolved.args ? ` ${resolved.args}` : ""}\`.`,
      );
      return;
    }

    this.pruneExpiredDrafts();
    const draft: NewThreadDraft = {
      id: crypto.randomBytes(6).toString("hex"),
      userId: interaction.user.id,
      channelId: channel.id,
      environmentId: env.environmentId,
      environmentLabel: env.environmentId ? env.label : undefined,
      projectId,
      projectTitle,
      prompt: resolved.prompt,
      providerInstanceId: initial.providerInstanceId,
      model: initial.model,
      effort: initial.effort,
      interactionMode: userPref?.interactionMode ?? "default",
      createdAt: Date.now(),
      catalog,
    };
    this.newThreadDrafts.set(draft.id, draft);
    await interaction.editReply(renderNewThreadPicker(draft, catalog));
  }
}
