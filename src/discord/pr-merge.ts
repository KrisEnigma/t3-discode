import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import { PICKER_CUSTOM_ID_PREFIX } from "./new-thread-picker.js";

export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];

/** The fields of T3 Code's `pull_request_read` that the bot uses. */
export interface PullRequestState {
  repository?: string;
  number?: number;
  url?: string;
  title?: string;
  state?: string;
  isDraft?: boolean;
  headBranch?: string;
  baseBranch?: string;
  headSha?: string;
  mergeability?: string;
  unresolvedThreads?: number;
  checks?: { passed?: number; pending?: number; failed?: number | unknown[] };
}

export interface PrMergeDraft {
  id: string;
  userId: string;
  repository: string;
  number: number;
  title: string;
  headSha: string;
  method?: MergeMethod;
  environmentId?: string;
  createdAt: number;
}

export function formatCheckCounts(checks: PullRequestState["checks"]): string {
  if (!checks) return "";
  const failed = Array.isArray(checks.failed) ? checks.failed.length : checks.failed;
  return [
    checks.passed !== undefined ? `✅ ${checks.passed}` : "",
    failed !== undefined ? `❌ ${failed}` : "",
    checks.pending !== undefined ? `⏳ ${checks.pending}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Why the pull request cannot be merged at all, if so. */
export function mergeBlocker(pr: PullRequestState): string | undefined {
  if (pr.state && pr.state !== "open") return `it is already ${pr.state}`;
  if (pr.isDraft) return "it is still a draft";
  if (!pr.headSha || !pr.repository || !pr.number) return "T3 Code did not return its details";
  if (pr.mergeability === "conflicting") return "it has conflicts with its base branch";
  return undefined;
}

export function formatMergeConfirmation(pr: PullRequestState, method?: MergeMethod): string {
  const failed = Array.isArray(pr.checks?.failed) ? pr.checks.failed.length : pr.checks?.failed;
  const warnings = [
    failed ? `${failed} failed ${failed === 1 ? "check" : "checks"}` : "",
    pr.checks?.pending ? `${pr.checks.pending} still running` : "",
    pr.unresolvedThreads ? `${pr.unresolvedThreads} unresolved review comments` : "",
  ].filter(Boolean);
  const name = `${pr.repository}#${pr.number}`;
  const title = (pr.title ?? "").replace(/\s+/g, " ").slice(0, 200);
  return [
    `🔀 **Merge ${pr.url ? `[${name}](<${pr.url}>)` : name}?**`,
    title,
    `\`${pr.headBranch ?? "?"}\` → \`${pr.baseBranch ?? "?"}\` · commit \`${pr.headSha?.slice(0, 7)}\`${method ? ` · ${method}` : ""}`,
    `Checks: ${formatCheckCounts(pr.checks) || "none"}`,
    ...(warnings.length > 0 ? [`⚠️ **${warnings.join(", ")}**`] : []),
  ].join("\n");
}

export function buildMergeRow(
  draftId: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.prMerge}${draftId}`)
      .setLabel("Merge")
      .setEmoji("🔀")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.prMergeCancel}${draftId}`)
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Secondary),
  );
}
