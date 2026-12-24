import type { T3ThreadMessageItem, T3ThreadReadResult } from "../mcp/client.js";
import { systemTimeZone } from "../time-zone.js";

/** Safety buffer added after a detected limit reset so the quota has rolled over. */
export const DEFAULT_RESUME_BUFFER_MS = 60_000;

export const DEFAULT_AUTO_RESUME_PROMPT =
  "Usage limits have reset. Please check the current state of the work (including any subagents or delegated tasks that stopped due to the limit) and continue from where you left off.";

export interface UsageLimitDetection {
  isUsageLimit: boolean;
  /** Exact or estimated reset timestamp in epoch milliseconds (before safety buffer). */
  resetAtMs?: number;
  /** Human-readable label for the limit window, e.g. "5-hour limit" or "7-day limit". */
  windowLabel?: string;
  /** Short raw detail from the thread (error or notice text). */
  detail?: string;
}

const USAGE_LIMIT_TEXT_RE =
  /\b(?:usage limit|rate limit|hit your (?:\d+-hour|5-hour|7-day|weekly|daily|monthly) limit|quota (?:exceeded|exhausted|reached|limit)|too many requests|429)\b/i;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function formatWindowKind(rawKind?: string): string | undefined {
  if (!rawKind) return undefined;
  const k = rawKind.toLowerCase();
  if (k === "five_hour" || k === "5h" || k === "5-hour") return "5-hour limit";
  if (k === "seven_day" || k === "7d" || k === "7-day" || k === "weekly") return "7-day limit";
  if (k === "daily" || k === "24h") return "daily limit";
  if (k === "monthly") return "monthly limit";
  return rawKind.replace(/_/g, " ");
}

/**
 * Extracts an exact epoch timestamp from T3 Code's native usage-limit itemId, e.g.:
 * `turn-item:provider:claudeAgent:native-item:usage-limit%3A...%3Afive_hour%3A1798068000`
 */
function parseEpochFromUsageLimitItemId(
  itemId?: string,
): { resetAtMs: number; windowLabel?: string } | undefined {
  if (!itemId) return undefined;
  const decoded = safeDecode(itemId);
  if (!decoded.includes("usage-limit")) return undefined;
  const match = /:([a-z0-9_-]+):(\d{10,13})$/i.exec(decoded);
  if (!match) return undefined;
  const rawNum = Number(match[2]);
  if (!Number.isFinite(rawNum) || rawNum <= 0) return undefined;
  const resetAtMs = match[2]!.length <= 10 ? rawNum * 1000 : rawNum;
  return {
    resetAtMs,
    windowLabel: formatWindowKind(match[1]),
  };
}

/**
 * Parses a relative duration like `4h 26m`, `45m`, `1d 2h`, `2 hours 15 mins`, `90s`.
 * Returns milliseconds, or undefined if no duration tokens are present.
 */
export function parseDurationMs(input: string): number | undefined {
  const trimmed = input.trim().replace(/^in\s+/i, "");
  if (!trimmed) return undefined;

  const tokenRe =
    /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/gi;
  let totalMs = 0;
  let matched = false;
  let consumed = "";

  for (const match of trimmed.matchAll(tokenRe)) {
    const num = Number(match[1]);
    const unit = match[2]!.toLowerCase();
    if (!Number.isFinite(num) || num < 0) return undefined;
    matched = true;
    consumed += match[0];
    if (unit.startsWith("d")) totalMs += num * 86_400_000;
    else if (unit.startsWith("h")) totalMs += num * 3_600_000;
    else if (unit.startsWith("m")) totalMs += num * 60_000;
    else if (unit.startsWith("s")) totalMs += num * 1_000;
  }

  if (!matched || totalMs <= 0) return undefined;
  // Ensure the input didn't contain unrelated words (only whitespace, commas, "and" allowed between tokens)
  const leftover = trimmed
    .replace(tokenRe, "")
    .replace(/[\s,]+/g, " ")
    .replace(/\band\b/gi, "")
    .trim();
  if (leftover.length > 0) return undefined;

  return Math.round(totalMs);
}

function getZonedDateParts(
  epochMs: number,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } | undefined {
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const parts = fmt.formatToParts(new Date(epochMs));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? NaN);
    const year = get("year");
    const month = get("month");
    const day = get("day");
    const rawHour = get("hour");
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = get("minute");
    const second = get("second");
    if ([year, month, day, hour, minute, second].some((n) => !Number.isFinite(n))) {
      return undefined;
    }
    return { year, month, day, hour, minute, second };
  } catch {
    return undefined;
  }
}

/**
 * Resolves a local wall-clock time (year, month, day, hour, minute) in an IANA timezone to epoch ms.
 */
function zonedWallClockToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number | undefined {
  // Start with UTC guess and refine twice to handle DST transitions accurately.
  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetUtcMs;
  for (let i = 0; i < 3; i++) {
    const actual = getZonedDateParts(guess, timeZone);
    if (!actual) return undefined;
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    );
    const diff = targetUtcMs - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/**
 * Parses a clock time like `20:25`, `8:20pm`, `8:20 pm`, `8pm` into the next occurrence
 * at or after `anchorMs` in `timeZone`.
 */
export function parseNextClockTimeMs(
  input: string,
  anchorMs = Date.now(),
  timeZone = systemTimeZone(),
): number | undefined {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*$/i.exec(input);
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minute = m[2] !== undefined ? Number(m[2]) : 0;
  const meridiem = m[3]?.toLowerCase();

  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute < 0 || minute > 59) {
    return undefined;
  }
  if (meridiem) {
    if (hour < 1 || hour > 12) return undefined;
    if (meridiem === "pm" && hour !== 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
  } else {
    if (m[2] === undefined) return undefined; // Bare integer like "8" without am/pm or :mm is ambiguous
    if (hour < 0 || hour > 23) return undefined;
  }

  const nowParts = getZonedDateParts(anchorMs, timeZone);
  if (!nowParts) return undefined;

  let candidate = zonedWallClockToEpochMs(
    nowParts.year,
    nowParts.month,
    nowParts.day,
    hour,
    minute,
    timeZone,
  );
  if (candidate === undefined) return undefined;

  if (candidate <= anchorMs) {
    // Roll to tomorrow in the same timezone
    const nextDayRef = getZonedDateParts(anchorMs + 86_400_000, timeZone);
    if (!nextDayRef) return undefined;
    candidate = zonedWallClockToEpochMs(
      nextDayRef.year,
      nextDayRef.month,
      nextDayRef.day,
      hour,
      minute,
      timeZone,
    );
  }
  return candidate;
}

function parseResetTimeFromText(
  text: string,
  anchorMs: number,
  fallbackTimeZone: string,
): number | undefined {
  // 1. ISO 8601 timestamp in text
  const isoMatch = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))\b/.exec(text);
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[1]!);
    if (Number.isFinite(parsed)) return parsed;
  }

  // 2. Relative duration after "resets in ..." or "try again in ..."
  const relMatch =
    /\b(?:resets?|try again|available|retry)\s+in\s+((?:\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])\s*(?:,|\band\b)?\s*)+)/i.exec(
      text,
    );
  if (relMatch) {
    const durMs = parseDurationMs(relMatch[1]!);
    if (durMs !== undefined) return anchorMs + durMs;
  }

  // 3. Clock time after "resets [at] 8:20pm (America/Santiago)" or "resets 20:20"
  const clockMatch =
    /\bresets?(?:\s+at)?\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2})(?:\s*\(([A-Za-z0-9_/+.-]+)\))?/i.exec(
      text,
    );
  if (clockMatch) {
    const tz = clockMatch[2] || fallbackTimeZone;
    const parsed = parseNextClockTimeMs(clockMatch[1]!, anchorMs, tz);
    if (parsed !== undefined) return parsed;
    if (clockMatch[2]) {
      return parseNextClockTimeMs(clockMatch[1]!, anchorMs, fallbackTimeZone);
    }
  }

  return undefined;
}

function itemTimestampMs(item: T3ThreadMessageItem, fallbackMs: number): number {
  const raw =
    (typeof item.updatedAt === "string" ? item.updatedAt : undefined) ??
    (typeof item.createdAt === "string" ? item.createdAt : undefined);
  if (!raw) return fallbackMs;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

/**
 * Inspects a T3 Code thread read response (and optional error string) to determine whether
 * the latest failure was caused by a provider usage/rate limit and, if so, when it resets.
 */
export function detectUsageLimit(
  readRes: T3ThreadReadResult | undefined,
  errorMessage?: string,
  nowMs = Date.now(),
  timeZone = systemTimeZone(),
): UsageLimitDetection {
  const items = readRes?.items ?? readRes?.messages ?? [];
  const latestRunId =
    readRes?.thread?.latestRunId ??
    readRes?.recentRuns?.[readRes.recentRuns.length - 1]?.runId ??
    readRes?.runs?.[readRes.runs.length - 1]?.runId;

  // Prefer inspecting items from the latest run, but also scan the tail (last 15 items)
  // because usage-limit notices sometimes appear right before a follow-up failure.
  const tail = items.slice(-15);
  const candidates = latestRunId
    ? [...tail.filter((i) => i.runId === latestRunId), ...tail.filter((i) => i.runId !== latestRunId)]
    : tail;

  let isUsageLimit = Boolean(errorMessage && USAGE_LIMIT_TEXT_RE.test(errorMessage));
  let resetAtMs: number | undefined;
  let windowLabel: string | undefined;
  let detail: string | undefined = isUsageLimit ? errorMessage : undefined;

  // Scan newest-first so we pick the most recent limit notice.
  for (let i = candidates.length - 1; i >= 0; i--) {
    const item = candidates[i]!;
    const itemId = item.itemId ?? item.id;
    const title = typeof item.title === "string" ? item.title : "";
    const text = String(item.text ?? item.content ?? "");
    const combined = [title, text].filter(Boolean).join(" — ");

    const fromId = parseEpochFromUsageLimitItemId(itemId);
    if (fromId) {
      isUsageLimit = true;
      if (resetAtMs === undefined) resetAtMs = fromId.resetAtMs;
      if (!windowLabel && fromId.windowLabel) windowLabel = fromId.windowLabel;
      if (!detail && combined) detail = combined;
    }

    if (combined && USAGE_LIMIT_TEXT_RE.test(combined)) {
      isUsageLimit = true;
      if (!detail) detail = combined;
      if (!windowLabel) {
        const winMatch = /\b(5-hour|7-day|weekly|daily|monthly)\s+limit\b/i.exec(combined);
        if (winMatch) windowLabel = `${winMatch[1]!.toLowerCase()} limit`;
      }
      if (resetAtMs === undefined) {
        const anchorMs = itemTimestampMs(item, nowMs);
        const parsed = parseResetTimeFromText(combined, anchorMs, timeZone);
        if (parsed !== undefined) resetAtMs = parsed;
      }
    }
  }

  if (isUsageLimit && resetAtMs === undefined && errorMessage) {
    resetAtMs = parseResetTimeFromText(errorMessage, nowMs, timeZone);
  }

  return {
    isUsageLimit,
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    ...(windowLabel ? { windowLabel } : {}),
    ...(detail ? { detail } : {}),
  };
}

/**
 * Parses a user-supplied `/resume when:...` expression into a future epoch timestamp.
 * Accepts:
 * - Relative durations: `30m`, `4h26m`, `1d 2h`, `in 45m`
 * - Clock times: `20:25`, `8:25pm`, `8:25 pm` (in `timeZone`, rolling to tomorrow if passed)
 * - ISO timestamps: `2026-12-23T23:21:00Z`
 */
export function parseResumeWhenInput(
  input: string,
  nowMs = Date.now(),
  timeZone = systemTimeZone(),
): { runAtMs?: number; error?: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { error: "Please provide a time such as `30m`, `4h26m`, `20:25`, or `8:25pm`." };
  }

  // 1. Duration
  const durMs = parseDurationMs(trimmed);
  if (durMs !== undefined) {
    return { runAtMs: nowMs + durMs };
  }

  // 2. Clock time
  const clockMs = parseNextClockTimeMs(trimmed, nowMs, timeZone);
  if (clockMs !== undefined) {
    return { runAtMs: clockMs };
  }

  // 3. ISO timestamp / explicit date-time
  if (/\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      if (parsed <= nowMs) {
        return { error: "That timestamp is already in the past." };
      }
      return { runAtMs: parsed };
    }
  }

  return {
    error: `Could not understand \`${trimmed}\`. Try a duration (\`45m\`, \`4h26m\`), a clock time (\`20:25\`, \`8:25pm\`), or an ISO timestamp.`,
  };
}

export function formatDiscordTimestamp(epochMs: number, style: "R" | "t" | "f" = "R"): string {
  return `<t:${Math.floor(epochMs / 1000)}:${style}>`;
}
