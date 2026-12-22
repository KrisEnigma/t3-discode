import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { systemTimeZone } from "../time-zone.js";

const execFileAsync = promisify(execFile);

export interface ClaudeLimitWindow {
  label: string;
  percent: number;
  resetsAt?: string;
}

export interface ClaudeLiveLimits {
  windows: ClaudeLimitWindow[];
  error?: string;
}

interface UsageBucket {
  day: string;
  provider: string;
  model: string;
  totals: {
    uncachedInputTokens?: number;
    cachedInputTokens?: number;
    cacheCreationTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
  };
  costUsd?: number;
  cacheSavingsUsd?: number;
  sessions?: number;
}

interface UsageSummaryCacheFile {
  entries?: Array<{
    summary?: {
      readAt?: string;
      timeZone?: string;
      sinceDay?: string;
      untilDay?: string;
      buckets?: UsageBucket[];
    };
  }>;
}

export function renderProgressBar(percent: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

export function formatResetCountdown(isoDate?: string, nowMs = Date.now(), timeZone = systemTimeZone()): string {
  if (!isoDate) return "";
  const targetMs = Date.parse(isoDate);
  if (!Number.isFinite(targetMs)) return "";

  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);

  const relParts: string[] = [];
  if (days > 0) relParts.push(`${days}d`);
  if (hours > 0 || days > 0) relParts.push(`${hours}h`);
  if (days === 0) relParts.push(`${mins}m`);

  let localTime = "";
  try {
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: days > 0 ? "short" : undefined,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    localTime = ` (${fmt.format(new Date(targetMs))})`;
  } catch {
    localTime = "";
  }

  return `resets in ${relParts.join(" ")}${localTime}`;
}

export function formatResetDurationCompact(isoDate?: string, nowMs = Date.now()): string {
  if (!isoDate) return "";
  const targetMs = Date.parse(isoDate);
  if (!Number.isFinite(targetMs)) return "";

  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);

  if (days > 0) return hours > 0 ? `${days}d${hours}h` : `${days}d`;
  if (hours > 0) return `${hours}h${mins}m`;
  return `${mins}m`;
}

export function formatTokensCompact(tokens: number): string {
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export async function fetchClaudeLiveLimits(
  credentialsPath = path.join(os.homedir(), ".claude", ".credentials.json"),
  fetchImpl: typeof fetch = fetch,
): Promise<ClaudeLiveLimits> {
  try {
    const raw = await fs.readFile(credentialsPath, "utf8");
    const parsed = JSON.parse(raw) as { claudeAiOauth?: { accessToken?: string } };
    const token = parsed.claudeAiOauth?.accessToken;
    if (!token) {
      return { windows: [], error: "No Claude OAuth token found" };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetchImpl("https://api.anthropic.com/api/oauth/usage", {
        headers: {
          Authorization: `Bearer ${token}`,
          "anthropic-beta": "oauth-2025-04-20",
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        return { windows: [], error: `Claude usage API returned HTTP ${res.status}` };
      }
      const data = (await res.json()) as {
        five_hour?: { utilization?: number; utilization_precise?: number; resets_at?: string } | null;
        seven_day?: { utilization?: number; utilization_precise?: number; resets_at?: string } | null;
        seven_day_opus?: { utilization?: number; utilization_precise?: number; resets_at?: string } | null;
        seven_day_sonnet?: { utilization?: number; utilization_precise?: number; resets_at?: string } | null;
      };

      const windows: ClaudeLimitWindow[] = [];
      const pushWindow = (
        label: string,
        w?: { utilization?: number; utilization_precise?: number; resets_at?: string } | null,
      ) => {
        if (!w || (w.utilization === undefined && w.utilization_precise === undefined)) return;
        const pct = Math.round((w.utilization_precise ?? w.utilization ?? 0) * 10) / 10;
        windows.push({ label, percent: pct, resetsAt: w.resets_at });
      };

      pushWindow("5-Hour Session", data.five_hour);
      pushWindow("7-Day Weekly", data.seven_day);
      pushWindow("7-Day Opus", data.seven_day_opus);
      pushWindow("7-Day Sonnet", data.seven_day_sonnet);
      return { windows };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      windows: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface ProviderUsageSummary {
  provider: string;
  totalTokens: number;
  outputTokens: number;
  costUsd: number;
  cacheSavingsUsd: number;
  sessions: number;
}

export async function readT3UsageSummary(
  days = 7,
  cachePath = path.join(os.homedir(), ".t3", "userdata", "usage-summary-cache-v1.json"),
): Promise<{
  readAt?: string;
  timeZone: string;
  untilDay?: string;
  daysIncluded: number;
  providers: ProviderUsageSummary[];
  totalCostUsd: number;
  totalCacheSavingsUsd: number;
  error?: string;
}> {
  try {
    const raw = await fs.readFile(cachePath, "utf8");
    const parsed = JSON.parse(raw) as UsageSummaryCacheFile;
    const summary = parsed.entries?.[parsed.entries.length - 1]?.summary;
    const buckets = summary?.buckets ?? [];
    const timeZone = summary?.timeZone ?? systemTimeZone();
    const untilDay = summary?.untilDay;

    // Filter to last `days` calendar days relative to the latest bucket/untilDay
    const uniqueDays = Array.from(new Set(buckets.map((b) => b.day))).sort();
    const cutoffDays = new Set(uniqueDays.slice(-days));

    const byProvider = new Map<string, ProviderUsageSummary>();
    let totalCostUsd = 0;
    let totalCacheSavingsUsd = 0;

    for (const b of buckets) {
      if (!cutoffDays.has(b.day)) continue;
      const cur = byProvider.get(b.provider) ?? {
        provider: b.provider,
        totalTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        cacheSavingsUsd: 0,
        sessions: 0,
      };
      const t = b.totals ?? {};
      cur.totalTokens +=
        (t.uncachedInputTokens ?? 0) +
        (t.cachedInputTokens ?? 0) +
        (t.cacheCreationTokens ?? 0) +
        (t.outputTokens ?? 0);
      cur.outputTokens += t.outputTokens ?? 0;
      cur.costUsd += b.costUsd ?? 0;
      cur.cacheSavingsUsd += b.cacheSavingsUsd ?? 0;
      cur.sessions += b.sessions ?? 0;
      byProvider.set(b.provider, cur);
      totalCostUsd += b.costUsd ?? 0;
      totalCacheSavingsUsd += b.cacheSavingsUsd ?? 0;
    }

    const providers = Array.from(byProvider.values()).sort((a, b) => b.costUsd - a.costUsd);
    return {
      readAt: summary?.readAt,
      timeZone,
      untilDay,
      daysIncluded: cutoffDays.size,
      providers,
      totalCostUsd,
      totalCacheSavingsUsd,
    };
  } catch (err) {
    return {
      timeZone: systemTimeZone(),
      daysIncluded: 0,
      providers: [],
      totalCostUsd: 0,
      totalCacheSavingsUsd: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function parseAntigravityUsageJson(
  rawJson: string,
  nowMs = Date.now(),
  timeZone = systemTimeZone(),
  compact = false,
): string[] {
  const parsed = JSON.parse(rawJson) as {
    command?: {
      data?: {
        groups?: Array<{
          name?: string;
          buckets?: Array<{
            name?: string;
            window?: string;
            remaining_fraction?: number;
            reset_time?: string;
          }>;
        }>;
      };
    };
  };

  const groups = parsed.command?.data?.groups ?? [];
  const lines: string[] = [];

  for (const group of groups) {
    const groupName = group.name ?? "Antigravity";
    const compactGroupName = groupName
      .replace(/^Gemini Models$/i, "Gemini")
      .replace(/^Claude and GPT models$/i, "Claude/GPT");
    const sortedBuckets = [...(group.buckets ?? [])].sort((a, b) => {
      const rank = (w?: string) => (w === "5h" ? 0 : w === "weekly" ? 1 : 2);
      return rank(a.window) - rank(b.window);
    });
    for (const bucket of sortedBuckets) {
      if (typeof bucket.remaining_fraction !== "number") continue;
      const remainingPct = Math.round(Math.max(0, Math.min(100, bucket.remaining_fraction * 100)) * 10) / 10;
      const winLabel =
        bucket.window === "5h"
          ? "5h"
          : bucket.window === "weekly"
            ? "7d"
            : bucket.name ?? "quota";
      const icon = remainingPct <= 10 ? "🔴" : remainingPct <= 25 ? "🟠" : "🟢";
      const bar = renderProgressBar(remainingPct);
      if (compact) {
        const reset = formatResetDurationCompact(bucket.reset_time, nowMs);
        lines.push(
          `${icon} **${compactGroupName} ${winLabel}:** \`${bar}\` **${remainingPct}%**${reset ? ` · ↻${reset}` : ""}`,
        );
      } else {
        const reset = formatResetCountdown(bucket.reset_time, nowMs, timeZone);
        lines.push(
          `${icon} **${groupName} (${winLabel}):** \`${bar}\` **${remainingPct}% left**${reset ? ` · ${reset}` : ""}`,
        );
      }
    }
  }

  return lines;
}

export async function fetchAntigravityLiveLimits(
  timeZone = systemTimeZone(),
  options?: { compact?: boolean },
): Promise<{
  lines: string[];
  error?: string;
}> {
  try {
    const home = os.homedir();
    const cleanPath = [
      path.join(home, ".local", "bin"),
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
    ].join(":");
    const { stdout } = await execFileAsync("agy", ["usage", "--json"], {
      timeout: 8000,
      maxBuffer: 256 * 1024,
      env: {
        HOME: home,
        PATH: cleanPath,
      },
    });
    const trimmed = stdout.trim();
    if (!trimmed) return { lines: [], error: "empty output" };

    const lines = parseAntigravityUsageJson(trimmed, Date.now(), timeZone, options?.compact === true);
    if (lines.length === 0) {
      return { lines: [], error: "no quota entries returned" };
    }
    return { lines };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes("sign in")) {
      return {
        lines: [],
        error: "not signed in to `agy` CLI (run `agy login` on the bot host to enable live Antigravity quota)",
      };
    }
    return { lines: [], error: "unavailable via `agy usage`" };
  }
}

export interface T3ProviderUsageLimitWindow {
  id?: string;
  kind?: string;
  label?: string;
  usedPercent?: number;
  resetsAt?: string;
  windowDurationMins?: number;
}

export interface T3ProviderUsageCacheEntry {
  instanceId?: string;
  driver?: string;
  displayName?: string;
  enabled?: boolean;
  status?: string;
  usageLimits?: {
    checkedAt?: string;
    windows?: T3ProviderUsageLimitWindow[];
    unavailable?: { reason?: string };
  };
}

// Providers that already render dedicated live sections (Claude API, agy CLI).
const DEDICATED_USAGE_DRIVERS = new Set(["claudeAgent", "antigravity"]);

export interface CursorUsageWindow {
  label: string;
  usedPercent: number;
  resetsAt?: string;
  detail?: string;
}

interface CursorAuthFile {
  accessToken?: string;
  refreshToken?: string;
  apiKey?: string;
}

interface CursorPeriodUsageResponse {
  billingCycleStart?: string | number;
  billingCycleEnd?: string | number;
  planUsage?: {
    totalPercentUsed?: number;
    autoPercentUsed?: number;
    apiPercentUsed?: number;
  };
  spendLimitUsage?: {
    pooledUsed?: number | string;
    pooledLimit?: number | string;
    pooledRemaining?: number | string;
    individualLimit?: number | string;
    individualUsed?: number | string;
    overallLimit?: number | string;
    overallUsed?: number | string;
    overallRemaining?: number | string;
    limitType?: string;
  };
  displayMessage?: string;
}

function toFiniteNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function parseCursorCurrentPeriodUsage(rawJson: string): CursorUsageWindow[] {
  const parsed = JSON.parse(rawJson) as CursorPeriodUsageResponse;
  const cycleEnd = toFiniteNumber(parsed.billingCycleEnd);
  const resetsAt = cycleEnd !== undefined && cycleEnd > 0 ? new Date(cycleEnd).toISOString() : undefined;

  // Enterprise/team accounts report a pooled spend cap instead of planUsage percentages.
  const spend = parsed.spendLimitUsage;
  if (spend) {
    const limit = toFiniteNumber(spend.overallLimit) ?? toFiniteNumber(spend.pooledLimit) ?? 0;
    const used = toFiniteNumber(spend.overallUsed) ?? toFiniteNumber(spend.pooledUsed) ?? 0;
    if (limit > 0) {
      const usedPercent = (used / limit) * 100;
      return [
        {
          label: "Monthly usage",
          usedPercent,
          resetsAt,
          detail: `$${(used / 100).toFixed(2)} / $${(limit / 100).toFixed(2)}`,
        },
      ];
    }
  }

  const plan = parsed.planUsage;
  if (!plan) return [];
  const windows: CursorUsageWindow[] = [];
  const seen = new Set<string>();
  const push = (label: string, percent: unknown) => {
    const usedPercent = toFiniteNumber(percent);
    if (usedPercent === undefined) return;
    const signature = `${usedPercent.toFixed(4)}|${resetsAt ?? ""}`;
    if (seen.has(signature)) return;
    seen.add(signature);
    windows.push({ label, usedPercent, resetsAt });
  };
  push("Overall", plan.totalPercentUsed);
  push("Cursor Models", plan.autoPercentUsed);
  push("Other Models", plan.apiPercentUsed);
  return windows;
}

async function readCursorAuthFile(authFilePath: string): Promise<CursorAuthFile | undefined> {
  try {
    const raw = await fs.readFile(authFilePath, "utf8");
    const parsed = JSON.parse(raw) as CursorAuthFile;
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function requestCursorCurrentPeriodUsage(accessToken: string, fetchImpl: typeof fetch): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    return await fetchImpl("https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "connect-protocol-version": "1",
        "x-cursor-client-type": "cli",
        "x-cursor-client-version": "1.5.5",
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ includePooledUsage: true }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function exchangeCursorApiKey(apiKey: string, fetchImpl: typeof fetch): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    return await fetchImpl("https://api2.cursor.sh/auth/exchange_user_api_key", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "x-cursor-client-type": "sdk",
        "x-cursor-client-version": "1.5.5",
        Accept: "application/json",
      },
      body: "{}",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchCursorCliUsageLimits(
  deps?: {
    authFilePath?: string;
    fetchImpl?: typeof fetch;
    refreshAuth?: (() => Promise<void>) | false;
  },
): Promise<{ windows: CursorUsageWindow[]; error?: string }> {
  const authFilePath = deps?.authFilePath ?? path.join(os.homedir(), ".config", "cursor", "auth.json");
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const requestUsage = (accessToken: string) => requestCursorCurrentPeriodUsage(accessToken, fetchImpl);

  try {
    let auth = await readCursorAuthFile(authFilePath);
    let accessToken = auth?.accessToken?.trim();
    if (!accessToken) {
      return { windows: [], error: "no Cursor CLI access token found" };
    }

    let res = await requestUsage(accessToken);
    if ((res.status === 401 || res.status === 403) && deps?.refreshAuth !== false) {
      try {
        if (deps?.refreshAuth) {
          await deps.refreshAuth();
        } else {
          const home = os.homedir();
          const cleanPath = [path.join(home, ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin"].join(":");
          await execFileAsync("cursor-agent", ["status"], {
            timeout: 8000,
            env: { HOME: home, PATH: cleanPath },
          });
        }
        auth = await readCursorAuthFile(authFilePath);
        accessToken = auth?.accessToken?.trim();
        if (accessToken) {
          res = await requestUsage(accessToken);
        }
      } catch {
        // Keep the original HTTP error below.
      }
    }

    if (!res.ok) {
      return { windows: [], error: `Cursor usage API returned HTTP ${res.status}` };
    }
    const windows = parseCursorCurrentPeriodUsage(await res.text());
    if (windows.length === 0) {
      return { windows: [], error: "Cursor usage API returned no plan limits" };
    }
    return { windows };
  } catch (err) {
    return { windows: [], error: err instanceof Error ? err.message : String(err) };
  }
}

function renderCursorCliUsageLines(
  account: string,
  windows: CursorUsageWindow[],
  nowMs: number,
  timeZone: string,
  compact: boolean,
): string[] {
  const lines: string[] = [];
  for (const w of windows) {
    const remainingPct = Math.round(Math.max(0, Math.min(100, 100 - w.usedPercent)) * 10) / 10;
    const icon = remainingPct <= 10 ? "🔴" : remainingPct <= 25 ? "🟠" : "🟢";
    const bar = renderProgressBar(remainingPct);
    if (compact) {
      const shortLabel = w.label
        .replace(/^Monthly usage$/i, "Monthly")
        .replace(/^Cursor Models$/i, "Cursor")
        .replace(/^Other Models$/i, "Other");
      const reset = formatResetDurationCompact(w.resetsAt, nowMs);
      lines.push(
        `${icon} **${account}·${shortLabel}:** \`${bar}\` **${remainingPct}%**${reset ? ` · ↻${reset}` : ""}`,
      );
    } else {
      const reset = formatResetCountdown(w.resetsAt, nowMs, timeZone);
      const detail = w.detail ? ` · ${w.detail}` : "";
      lines.push(
        `${icon} **${account} — ${w.label}:** \`${bar}\` **${remainingPct}% left**${detail}${reset ? ` · ${reset}` : ""}`,
      );
    }
  }
  return lines;
}

export function formatT3ProviderUsageLimitLines(
  entries: T3ProviderUsageCacheEntry[],
  nowMs = Date.now(),
  timeZone = systemTimeZone(),
  compact = false,
): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    const driver = entry.driver ?? "";
    if (DEDICATED_USAGE_DRIVERS.has(driver)) continue;
    const windows = entry.usageLimits?.windows ?? [];
    if (windows.length === 0) continue;

    const key = entry.instanceId ?? entry.displayName ?? driver;
    if (seen.has(key)) continue;
    seen.add(key);

    const account = entry.displayName?.trim() || entry.instanceId || driver || "Provider";
    const seenWindows = new Set<string>();
    for (const w of windows) {
      if (typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) continue;
      const windowSignature = `${w.usedPercent.toFixed(4)}|${w.resetsAt ?? ""}`;
      if (seenWindows.has(windowSignature)) continue;
      seenWindows.add(windowSignature);
      const remainingPct = Math.round(Math.max(0, Math.min(100, 100 - w.usedPercent)) * 10) / 10;
      const icon = remainingPct <= 10 ? "🔴" : remainingPct <= 25 ? "🟠" : "🟢";
      const bar = renderProgressBar(remainingPct);
      const winLabel = w.label?.trim() || w.id || w.kind || "quota";
      if (compact) {
        const shortLabel = winLabel.replace(/^Cursor Models$/i, "Cursor");
        const reset = formatResetDurationCompact(w.resetsAt, nowMs);
        lines.push(
          `${icon} **${account}·${shortLabel}:** \`${bar}\` **${remainingPct}%**${reset ? ` · ↻${reset}` : ""}`,
        );
      } else {
        const reset = formatResetCountdown(w.resetsAt, nowMs, timeZone);
        lines.push(
          `${icon} **${account} — ${winLabel}:** \`${bar}\` **${remainingPct}% left**${reset ? ` · ${reset}` : ""}`,
        );
      }
    }
  }

  return lines;
}

interface T3ProviderInstanceSetting {
  driver?: string;
  displayName?: string;
  enabled?: boolean;
  environment?: Array<{ name?: string; value?: string; valueRedacted?: boolean }>;
}

interface T3SettingsFile {
  providerInstances?: Record<string, T3ProviderInstanceSetting>;
}

function encodeT3SecretName(name: string): string {
  return Buffer.from(name, "utf8").toString("base64url").replace(/=+$/, "");
}

export async function fetchCursorAccountsLiveLimits(
  timeZone = systemTimeZone(),
  compact = false,
  options?: {
    settingsPath?: string;
    secretsDir?: string;
    cursorAuthFilePath?: string;
    fetchCursorCli?: typeof fetchCursorCliUsageLimits;
    fetchImpl?: typeof fetch;
    nowMs?: number;
  },
): Promise<{ lines: string[]; error?: string }> {
  const settingsPath = options?.settingsPath ?? path.join(os.homedir(), ".t3", "userdata", "settings.json");
  const secretsDir = options?.secretsDir ?? path.join(os.homedir(), ".t3", "userdata", "secrets");
  const fetchImpl = options?.fetchImpl ?? fetch;
  const nowMs = options?.nowMs ?? Date.now();
  const lines: string[] = [];

  let settings: T3SettingsFile = {};
  try {
    settings = JSON.parse(await fs.readFile(settingsPath, "utf8")) as T3SettingsFile;
  } catch {
    settings = {};
  }

  const instances = settings.providerInstances ?? {};
  for (const [instanceId, cfg] of Object.entries(instances)) {
    if (cfg.driver !== "cursor" || cfg.enabled === false) continue;
    const apiKeyEnv = (cfg.environment ?? []).find((entry) => entry.name === "CURSOR_API_KEY");
    if (!apiKeyEnv) continue;

    let apiKey = typeof apiKeyEnv.value === "string" ? apiKeyEnv.value.trim() : "";
    if (!apiKey) {
      const secretPath = path.join(
        secretsDir,
        `provider-env-${encodeT3SecretName(instanceId)}-${encodeT3SecretName("CURSOR_API_KEY")}.bin`,
      );
      try {
        apiKey = (await fs.readFile(secretPath, "utf8")).trim();
      } catch {
        apiKey = "";
      }
    }
    if (!apiKey) continue;

    try {
      const exchangeRes = await exchangeCursorApiKey(apiKey, fetchImpl);
      if (!exchangeRes.ok) continue;
      const { accessToken } = (await exchangeRes.json()) as { accessToken?: string };
      if (!accessToken) continue;
      const usageRes = await requestCursorCurrentPeriodUsage(accessToken, fetchImpl);
      if (!usageRes.ok) continue;
      const windows = parseCursorCurrentPeriodUsage(await usageRes.text());
      if (windows.length === 0) continue;
      const account = cfg.displayName?.trim() || instanceId;
      lines.push(...renderCursorCliUsageLines(account, windows, nowMs, timeZone, compact));
    } catch {
      // Skip this account and try the next one.
    }
  }

  // The default Cursor CLI account authenticates via ~/.config/cursor/auth.json.
  const fetchCursorCli = options?.fetchCursorCli ?? fetchCursorCliUsageLimits;
  const cliUsage = await fetchCursorCli({ authFilePath: options?.cursorAuthFilePath }).catch(() => ({
    windows: [] as CursorUsageWindow[],
  }));
  if (cliUsage.windows.length > 0) {
    const cliName =
      instances.cursor?.displayName?.trim() ||
      "Grok Build";
    lines.push(...renderCursorCliUsageLines(cliName, cliUsage.windows, nowMs, timeZone, compact));
  }

  if (lines.length === 0) {
    return { lines: [], error: "no live Cursor accounts found" };
  }
  return { lines };
}

export async function fetchT3ProviderLiveLimits(
  timeZone = systemTimeZone(),
  cacheDir = path.join(os.homedir(), ".t3", "caches"),
  options?: {
    compact?: boolean;
    fetchCursorCli?: typeof fetchCursorCliUsageLimits;
    cursorAuthFilePath?: string;
    settingsPath?: string;
    secretsDir?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<{ lines: string[]; error?: string }> {
  let fileNames: string[];
  try {
    fileNames = (await fs.readdir(cacheDir)).filter((name) => name.endsWith(".json"));
  } catch {
    fileNames = [];
  }

  const entries: T3ProviderUsageCacheEntry[] = [];
  for (const name of fileNames) {
    try {
      const raw = await fs.readFile(path.join(cacheDir, name), "utf8");
      const parsed = JSON.parse(raw) as T3ProviderUsageCacheEntry;
      if (parsed && typeof parsed === "object") entries.push(parsed);
    } catch {
      // Ignore malformed cache files.
    }
  }

  const nowMs = Date.now();
  const compact = options?.compact === true;

  // Query Cursor/Grok accounts live. T3's cache can be stale (hourly probes) and
  // cannot read Enterprise/Cursor-CLI pooled usage, so live API data is preferred.
  const liveCursor = await fetchCursorAccountsLiveLimits(timeZone, compact, {
    settingsPath: options?.settingsPath,
    secretsDir: options?.secretsDir,
    cursorAuthFilePath: options?.cursorAuthFilePath,
    fetchCursorCli: options?.fetchCursorCli,
    fetchImpl: options?.fetchImpl,
    nowMs,
  });

  let lines: string[];
  if (liveCursor.lines.length > 0) {
    const cachedNonCursor = formatT3ProviderUsageLimitLines(
      entries.filter((entry) => entry.driver !== "cursor"),
      nowMs,
      timeZone,
      compact,
    );
    lines = [...cachedNonCursor, ...liveCursor.lines];
  } else {
    lines = formatT3ProviderUsageLimitLines(entries, nowMs, timeZone, compact);
  }

  if (lines.length === 0) {
    return { lines: [], error: "no provider usage limits cached in T3" };
  }
  return { lines };
}

export interface DeepSeekBalanceInfo {
  currency?: string;
  total_balance?: string;
  granted_balance?: string;
  topped_up_balance?: string;
}

export interface DeepSeekBalanceResponse {
  is_available?: boolean;
  balance_infos?: DeepSeekBalanceInfo[];
}

export function parseDeepSeekBalanceJson(rawJson: string): string[] {
  const parsed = JSON.parse(rawJson) as DeepSeekBalanceResponse;
  const infos = Array.isArray(parsed.balance_infos) ? parsed.balance_infos : [];
  const lines: string[] = [];

  for (const info of infos) {
    const rawTotal = info.total_balance;
    if (rawTotal === undefined || rawTotal === null) continue;
    const totalNum = Number(rawTotal);
    const currency = (info.currency ?? "USD").toUpperCase();
    const amount =
      Number.isFinite(totalNum)
        ? `${currency === "USD" ? "$" : ""}${totalNum.toFixed(2)}${currency === "USD" ? "" : ` ${currency}`}`
        : `${rawTotal} ${currency}`;

    const usable = parsed.is_available !== false && (!Number.isFinite(totalNum) || totalNum > 0);
    const icon = !usable || (Number.isFinite(totalNum) && totalNum <= 1)
      ? "🔴"
      : Number.isFinite(totalNum) && totalNum <= 3
        ? "🟠"
        : "🟢";

    const grantedNum = Number(info.granted_balance);
    const hasGranted = info.granted_balance !== undefined && info.granted_balance !== null &&
      (!Number.isFinite(grantedNum) || grantedNum > 0);
    const breakdown: string[] = [];
    if (hasGranted) {
      if (info.topped_up_balance !== undefined && info.topped_up_balance !== null) {
        const toppedUpNum = Number(info.topped_up_balance);
        const toppedUp = Number.isFinite(toppedUpNum) ? toppedUpNum.toFixed(2) : info.topped_up_balance;
        breakdown.push(`topped-up $${toppedUp}`);
      }
      breakdown.push(`granted $${Number.isFinite(grantedNum) ? grantedNum.toFixed(2) : info.granted_balance}`);
    }

    const suffix = breakdown.length > 0 ? ` (${breakdown.join(" · ")})` : "";
    lines.push(
      `${icon} **DeepSeek:** **${amount} left**${suffix}${parsed.is_available === false ? " · unavailable" : ""}`,
    );
  }

  return lines;
}

export async function readDeepSeekApiKey(
  env: NodeJS.ProcessEnv = process.env,
  opencodeDbPath = path.join(os.homedir(), ".local", "share", "opencode", "opencode.db"),
): Promise<string | undefined> {
  const fromEnv = env.DEEPSEEK_API_KEY?.trim();
  if (fromEnv) return fromEnv;

  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(opencodeDbPath, { readOnly: true });
    try {
      const row = db
        .prepare("SELECT value FROM credential WHERE integration_id = 'deepseek' AND active = 1 LIMIT 1")
        .get() as { value?: string } | undefined;
      if (!row?.value) return undefined;
      const parsed = JSON.parse(row.value) as { key?: string };
      return parsed.key?.trim() || undefined;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

export async function fetchDeepSeekLiveLimits(
  deps?: {
    apiKey?: string;
    fetchImpl?: typeof fetch;
    opencodeDbPath?: string;
  },
): Promise<{ lines: string[]; error?: string }> {
  try {
    const apiKey = deps?.apiKey ?? (await readDeepSeekApiKey(process.env, deps?.opencodeDbPath));
    if (!apiKey) {
      return { lines: [], error: "no DeepSeek API key found (set DEEPSEEK_API_KEY or connect DeepSeek in OpenCode)" };
    }
    const fetchImpl = deps?.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetchImpl("https://api.deepseek.com/user/balance", {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        return { lines: [], error: `DeepSeek balance API returned HTTP ${res.status}` };
      }
      const lines = parseDeepSeekBalanceJson(await res.text());
      if (lines.length === 0) {
        return { lines: [], error: "no DeepSeek balance entries returned" };
      }
      return { lines };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return { lines: [], error: err instanceof Error ? err.message : String(err) };
  }
}

const CLAUDE_USAGE_MIN_FETCH_INTERVAL_MS = 120_000; // 2 min between calls to avoid Anthropic HTTP 429
const CLAUDE_USAGE_429_BACKOFF_MS = 300_000; // 5 min backoff after HTTP 429

let lastClaudeFetchAt = 0;
let claudeBackoffUntil = 0;
let lastGoodClaudeLines: string[] = [];
let lastClaudeError: string | undefined;

export function resetUsageLimitCacheForTests(): void {
  lastClaudeFetchAt = 0;
  claudeBackoffUntil = 0;
  lastGoodClaudeLines = [];
  lastClaudeError = undefined;
}

export async function fetchLiveUsageLimitLines(
  timeZone = systemTimeZone(),
  deps?: {
    fetchClaude?: typeof fetchClaudeLiveLimits;
    fetchAgy?: typeof fetchAntigravityLiveLimits;
    fetchProviderCache?: typeof fetchT3ProviderLiveLimits;
    fetchDeepSeek?: typeof fetchDeepSeekLiveLimits;
    nowMs?: number;
  },
): Promise<string[]> {
  const nowMs = deps?.nowMs ?? Date.now();
  const fetchClaude = deps?.fetchClaude ?? fetchClaudeLiveLimits;
  const fetchAgy = deps?.fetchAgy ?? fetchAntigravityLiveLimits;
  const fetchProviderCache = deps?.fetchProviderCache ?? fetchT3ProviderLiveLimits;
  const fetchDeepSeek = deps?.fetchDeepSeek ?? fetchDeepSeekLiveLimits;

  const shouldFetchClaude =
    nowMs >= claudeBackoffUntil &&
    (lastClaudeFetchAt === 0 || nowMs - lastClaudeFetchAt >= CLAUDE_USAGE_MIN_FETCH_INTERVAL_MS);

  const [claude, agy, providerCache, deepseek] = await Promise.all([
    shouldFetchClaude ? fetchClaude() : Promise.resolve(null),
    fetchAgy(timeZone, { compact: true }),
    fetchProviderCache(timeZone, undefined, { compact: true }).catch(() => ({ lines: [] as string[] })),
    fetchDeepSeek().catch(() => ({ lines: [] as string[] })),
  ]);

  if (claude !== null) {
    lastClaudeFetchAt = nowMs;
    if (claude.windows.length > 0) {
      const freshClaudeLines: string[] = [];
      for (const w of claude.windows) {
        const remainingPct = Math.round(Math.max(0, Math.min(100, 100 - w.percent)) * 10) / 10;
        const icon = remainingPct <= 10 ? "🔴" : remainingPct <= 25 ? "🟠" : "🟢";
        const bar = renderProgressBar(remainingPct);
        const shortLabel = w.label
          .replace(/^5-Hour Session$/i, "5h")
          .replace(/^7-Day Weekly$/i, "7d")
          .replace(/^7-Day Opus$/i, "7d Opus")
          .replace(/^7-Day Sonnet$/i, "7d Sonnet");
        const reset = formatResetDurationCompact(w.resetsAt, nowMs);
        freshClaudeLines.push(
          `${icon} **Claude ${shortLabel}:** \`${bar}\` **${remainingPct}%**${reset ? ` · ↻${reset}` : ""}`,
        );
      }
      lastGoodClaudeLines = freshClaudeLines;
      lastClaudeError = undefined;
    } else if (claude.error) {
      lastClaudeError = claude.error;
      if (claude.error.includes("429")) {
        claudeBackoffUntil = nowMs + CLAUDE_USAGE_429_BACKOFF_MS;
      }
    }
  }

  const lines: string[] = [];
  if (lastGoodClaudeLines.length > 0) {
    lines.push(...lastGoodClaudeLines);
  } else if (lastClaudeError) {
    lines.push(`⚠️ **Claude:** ${lastClaudeError}`);
  }
  if (agy.lines.length > 0) {
    lines.push(...agy.lines);
  }
  if (providerCache.lines.length > 0) {
    lines.push(...providerCache.lines);
  }
  if (deepseek.lines.length > 0) {
    lines.push(...deepseek.lines);
  }
  return lines;
}

export async function buildUsageReport(days = 7, timeZone = systemTimeZone()): Promise<string> {
  const [claude, agy, providerCache, deepseek, t3] = await Promise.all([
    fetchClaudeLiveLimits(),
    fetchAntigravityLiveLimits(timeZone),
    fetchT3ProviderLiveLimits(timeZone).catch(() => ({ lines: [] as string[], error: "T3 provider cache unavailable" })),
    fetchDeepSeekLiveLimits().catch(() => ({ lines: [] as string[], error: "DeepSeek balance unavailable" })),
    readT3UsageSummary(days),
  ]);
  const lines: string[] = ["📊 **Usage & Rate Limits**", ""];

  lines.push("**Claude Plan Limits (Live)**");
  if (claude.windows.length > 0) {
    for (const w of claude.windows) {
      const remainingPct = Math.round(Math.max(0, Math.min(100, 100 - w.percent)) * 10) / 10;
      const icon = remainingPct <= 10 ? "🔴" : remainingPct <= 25 ? "🟠" : "🟢";
      const bar = renderProgressBar(remainingPct);
      const reset = formatResetCountdown(w.resetsAt, Date.now(), timeZone);
      lines.push(
        `${icon} **${w.label}:** \`${bar}\` **${remainingPct}% left**${reset ? ` · ${reset}` : ""}`,
      );
    }
  } else {
    lines.push(`• *Unavailable${claude.error ? ` (${claude.error})` : ""}*`);
  }

  lines.push("");
  lines.push("**Antigravity Quota (Live)**");
  if (agy.lines.length > 0) {
    lines.push(...agy.lines);
  } else {
    lines.push(`• *${agy.error ?? "Unavailable"}*`);
  }

  lines.push("");
  lines.push("**Cursor / Grok Build Quota (Live)**");
  if (providerCache.lines.length > 0) {
    lines.push(...providerCache.lines);
  } else {
    lines.push(`• *${providerCache.error ?? "Unavailable"}*`);
  }

  lines.push("");
  lines.push("**DeepSeek Balance (Live)**");
  if (deepseek.lines.length > 0) {
    lines.push(...deepseek.lines);
  } else {
    lines.push(`• *${deepseek.error ?? "Unavailable"}*`);
  }

  lines.push("");
  const rangeNote = t3.untilDay ? `last ${t3.daysIncluded} active days through \`${t3.untilDay}\`` : `last ${days} days`;
  lines.push(`**T3 Code Usage Cache** (*${rangeNote}*)`);
  if (t3.providers.length > 0) {
    for (const p of t3.providers) {
      const costStr = p.costUsd > 0 ? `$${p.costUsd.toFixed(2)}` : "free";
      lines.push(
        `• **${p.provider}:** \`${formatTokensCompact(p.totalTokens)}\` tokens (\`${formatTokensCompact(p.outputTokens)}\` out) · ${costStr} · ${p.sessions} sessions`,
      );
    }
    lines.push(
      `**Total:** $${t3.totalCostUsd.toFixed(2)} *(cache saved $${t3.totalCacheSavingsUsd.toFixed(2)})*`,
    );
  } else {
    lines.push(`• *No cached usage data${t3.error ? ` (${t3.error})` : ""}*`);
  }

  return lines.join("\n");
}
