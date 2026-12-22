import { EmbedBuilder } from "discord.js";
import type { T3EnvironmentLink, T3EnvironmentReadResult } from "../mcp/client.js";
import type { ThreadBinding, ThreadStatusKind } from "../state/store.js";
import { formatThreadStatusPrefix } from "./markdown.js";
import { localEnvTag } from "./local-env.js";

const PROJECT_EMOJI_RULES: Array<{ pattern: RegExp; emoji: string }> = [
  { pattern: /\bno[\s_-]*project\b|\bscratch/i, emoji: "⚡" },
  { pattern: /dropship|shop|store|commerce|order/i, emoji: "📦" },
  { pattern: /discord|bot|telegram|chat|slack/i, emoji: "🤖" },
  { pattern: /doom|game|elden|ps5|xbox|nintendo|steam/i, emoji: "🎮" },
  { pattern: /punktfunk|client|console|tv|webos|tizen|moonlight/i, emoji: "🕹️" },
  { pattern: /tool|util|script|cli|deploy|infra|ops/i, emoji: "🛠️" },
  { pattern: /web|site|app|frontend|ui|panel|dashboard/i, emoji: "🌐" },
  { pattern: /api|server|backend|db|data/i, emoji: "⚙️" },
  { pattern: /ai|llm|agent|ml|model/i, emoji: "🧠" },
  { pattern: /doc|note|wiki|blog/i, emoji: "📝" },
];

export function pickProjectChannelEmoji(title: string): string {
  for (const rule of PROJECT_EMOJI_RULES) {
    if (rule.pattern.test(title)) {
      return rule.emoji;
    }
  }
  return "📁";
}

/**
 * Formats a T3 project title into a Discord-safe emoji-prefixed channel name
 * matching the server style (e.g. "My App" -> "🌐・my-app", "No project" -> "⚡・scratchpad").
 */
export function formatProjectChannelName(title: string): string {
  const trimmed = title.trim();
  if (/^no[\s_-]*project$/i.test(trimmed)) {
    return "⚡・scratchpad";
  }
  const emoji = pickProjectChannelEmoji(trimmed);
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${emoji}・${slug || "project"}`;
}

export interface OpsEnvironmentStatus {
  label: string;
  isLocal?: boolean;
  reachable: boolean;
  statusText: string;
  read?: T3EnvironmentReadResult;
}

export interface OpsDashboardInput {
  environments: OpsEnvironmentStatus[];
  threads: ThreadBinding[];
  activeT3ThreadIds: Set<string>;
  usageLimitLines?: string[];
  /** Tag shown for threads on the local environment (default "local"). */
  localEnvTag?: string;
  updatedAt?: Date;
}

export function formatMachineMetrics(read?: T3EnvironmentReadResult): string {
  const m = read?.machine;
  if (!m) return "";
  const parts: string[] = [];
  const cpuPct =
    typeof m.cpuUsedPercent === "number" && Number.isFinite(m.cpuUsedPercent)
      ? m.cpuUsedPercent
      : typeof m.cpuPercent === "number" && Number.isFinite(m.cpuPercent)
        ? m.cpuPercent
        : undefined;
  if (cpuPct !== undefined) {
    parts.push(`CPU ${Math.round(cpuPct)}%`);
  } else if (typeof m.loadAvg1m === "number" && Number.isFinite(m.loadAvg1m)) {
    parts.push(`load ${m.loadAvg1m.toFixed(2)}`);
  }

  if (typeof m.memoryUsedPercent === "number" && Number.isFinite(m.memoryUsedPercent)) {
    parts.push(`RAM ${Math.round(m.memoryUsedPercent)}%`);
  } else if (
    typeof m.memoryAvailableGb === "number" &&
    typeof m.memoryTotalGb === "number" &&
    m.memoryTotalGb > 0
  ) {
    const usedPct = Math.round(((m.memoryTotalGb - m.memoryAvailableGb) / m.memoryTotalGb) * 100);
    parts.push(`RAM ${Math.max(0, Math.min(100, usedPct))}%`);
  } else if (
    typeof m.memoryFreeMb === "number" &&
    typeof m.memoryTotalMb === "number" &&
    m.memoryTotalMb > 0
  ) {
    const usedPct = Math.round(((m.memoryTotalMb - m.memoryFreeMb) / m.memoryTotalMb) * 100);
    parts.push(`RAM ${Math.max(0, Math.min(100, usedPct))}%`);
  }

  if (typeof m.diskFreeGb === "number" && Number.isFinite(m.diskFreeGb)) {
    parts.push(`${Math.round(m.diskFreeGb)}GB free`);
  }

  if (typeof m.activeRuns === "number" && m.activeRuns > 0) {
    parts.push(`${m.activeRuns} run${m.activeRuns === 1 ? "" : "s"}`);
  }

  if (m.pressure && typeof m.pressure === "object") {
    const warnings = Object.entries(m.pressure)
      .filter(([, level]) => typeof level === "string" && level !== "none" && level !== "ok")
      .map(([kind, level]) => `${kind}:${level}`);
    if (warnings.length > 0) {
      parts.push(`⚠️ ${warnings.join(", ")}`);
    }
  }

  return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
}

function effectiveThreadStatus(
  binding: ThreadBinding,
  activeT3ThreadIds: Set<string>,
): ThreadStatusKind {
  if (activeT3ThreadIds.has(binding.t3ThreadId)) {
    if (binding.currentStatus === "waiting" || binding.currentStatus === "delegating") {
      return binding.currentStatus;
    }
    return "working";
  }
  return binding.currentStatus ?? "idle";
}

function formatThreadDashboardLine(
  binding: ThreadBinding,
  status: ThreadStatusKind,
  localTag: string,
): string {
  const prefix = formatThreadStatusPrefix(status) || "• ";
  const env = `\`${binding.environmentLabel || localTag}\``;
  const project = binding.t3ProjectTitle ? ` · **${binding.t3ProjectTitle}**` : "";
  const model = binding.currentModel
    ? ` · \`${binding.currentModel.replace(/^opencode\//i, "")}\``
    : "";
  return `${prefix}<#${binding.discordThreadId}> (${env}${project}${model})`;
}

export function buildOpsDashboardEmbed(input: OpsDashboardInput): {
  embed: EmbedBuilder;
  fingerprint: string;
} {
  const localTag = input.localEnvTag ?? localEnvTag();
  const envLines = input.environments.map((env) => {
    const icon = env.reachable ? "🟢" : "🔴";
    const metrics = env.reachable ? formatMachineMetrics(env.read) : "";
    const statusDetail = env.reachable ? env.statusText : `unreachable (${env.statusText})`;
    return `${icon} **${env.label}** — ${statusDetail}${metrics}`;
  });

  const sortedThreads = [...input.threads].sort(
    (a, b) => Date.parse(b.updatedAt || "0") - Date.parse(a.updatedAt || "0"),
  );

  const activeThreads: string[] = [];
  const waitingThreads: string[] = [];
  const recentIdleThreads: string[] = [];

  for (const t of sortedThreads) {
    const st = effectiveThreadStatus(t, input.activeT3ThreadIds);
    if (st === "waiting") {
      waitingThreads.push(formatThreadDashboardLine(t, st, localTag));
    } else if (st === "working" || st === "delegating") {
      activeThreads.push(formatThreadDashboardLine(t, st, localTag));
    } else if (recentIdleThreads.length < 6) {
      recentIdleThreads.push(formatThreadDashboardLine(t, st, localTag));
    }
  }

  const workingBlock = [
    ...waitingThreads.slice(0, 8),
    ...activeThreads.slice(0, 8),
  ].join("\n");

  const recentBlock = recentIdleThreads.join("\n");

  const allReachable = input.environments.every((e) => e.reachable);
  const hasWaiting = waitingThreads.length > 0;
  const color = !allReachable
    ? 0xed4245 // red
    : hasWaiting
      ? 0xfee75c // yellow
      : activeThreads.length > 0
        ? 0x5865f2 // blurple
        : 0x57f287; // green

  const usageBlock =
    input.usageLimitLines && input.usageLimitLines.length > 0
      ? input.usageLimitLines.join("\n").slice(0, 1024)
      : "";

  const fields = [
    {
      name: "🖥️ Machines",
      value: envLines.length > 0 ? envLines.join("\n").slice(0, 1024) : "_No environments detected_",
    },
    ...(usageBlock
      ? [
          {
            name: "⚡ Usage Limits",
            value: usageBlock,
          },
        ]
      : []),
    {
      name: `🔄 Active & Waiting (${activeThreads.length + waitingThreads.length})`,
      value: workingBlock ? workingBlock.slice(0, 1024) : "_All quiet — no active runs._",
    },
    {
      name: "🕘 Recent Threads",
      value: recentBlock ? recentBlock.slice(0, 1024) : "_No recent threads yet._",
    },
  ];

  const embed = new EmbedBuilder()
    .setTitle("📡 T3 Code Operations Dashboard")
    .setColor(color)
    .addFields(fields)
    .setFooter({ text: `Tracked threads: ${input.threads.length} · Auto-updates` })
    .setTimestamp(input.updatedAt ?? new Date());

  // Fingerprint excludes timestamp so we only edit the Discord message when real content changes.
  const fingerprint = JSON.stringify({
    color,
    envLines,
    usageBlock,
    workingBlock,
    recentBlock,
    total: input.threads.length,
  });

  return { embed, fingerprint };
}

export type OpsInboxAlertKind =
  | "approval"
  | "question"
  | "failed"
  | "completed"
  | "env_down"
  | "env_up";

export interface OpsInboxAlert {
  kind: OpsInboxAlertKind;
  title: string;
  detail?: string;
  discordThreadId?: string;
  projectTitle?: string;
  environmentLabel?: string;
  mentionUserId?: string;
}

export function formatOpsInboxAlert(alert: OpsInboxAlert): string {
  const iconMap: Record<OpsInboxAlertKind, string> = {
    approval: "🔐",
    question: "⏳",
    failed: "❌",
    completed: "✅",
    env_down: "🔴",
    env_up: "🟢",
  };
  const icon = iconMap[alert.kind];
  const meta: string[] = [];
  if (alert.environmentLabel) meta.push(`\`${alert.environmentLabel}\``);
  if (alert.projectTitle) meta.push(`**${alert.projectTitle}**`);
  if (alert.discordThreadId) meta.push(`<#${alert.discordThreadId}>`);
  const metaLine = meta.length > 0 ? `\n${meta.join(" · ")}` : "";
  const detailLine = alert.detail ? `\n> ${alert.detail.replace(/\s+/g, " ").trim().slice(0, 280)}` : "";
  const mention =
    alert.mentionUserId && (alert.kind === "approval" || alert.kind === "question" || alert.kind === "failed")
      ? `<@${alert.mentionUserId}> `
      : "";
  return `${icon} ${mention}**${alert.title}**${metaLine}${detailLine}`;
}

export function shouldSuppressOpsInboxNotification(alert: OpsInboxAlert): boolean {
  // Alerts tied to a Discord thread already notify in that thread itself,
  // and recovery notices ("env_up") do not need a push notification.
  // Only standalone outage alerts ("env_down") should notify loudly.
  return Boolean(alert.discordThreadId) || alert.kind !== "env_down";
}

export function normalizeEnvLinkStatus(link: T3EnvironmentLink): {
  reachable: boolean;
  statusText: string;
} {
  const status = (link.status ?? "unknown").toLowerCase();
  const reachable = status === "reachable" || status === "online" || status === "connected";
  return { reachable, statusText: link.status || "unknown" };
}
