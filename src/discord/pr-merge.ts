import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import { PICKER_CUSTOM_ID_PREFIX } from "./new-thread-picker.js";

export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];

export interface PullRequestTarget {
  number: number;
  repository?: string;
  title?: string;
  url?: string;
  state?: string;
  isDraft?: boolean;
}

export interface PrMergeDraft extends PullRequestTarget {
  id: string;
  userId: string;
  method?: MergeMethod;
  createdAt: number;
}

export function pullRequestName(pr: PullRequestTarget): string {
  return `${pr.repository ?? "PR "}#${pr.number}`;
}

/** The pull request a command is about, or what to tell the user if that is unclear. */
export function pickPullRequest(
  linked: Array<Partial<PullRequestTarget>>,
  wanted: { number?: number; repository?: string },
): PullRequestTarget | string {
  const known = linked.filter((pr): pr is PullRequestTarget => pr.number !== undefined);
  if (wanted.number !== undefined) {
    const match = known.find(
      (pr) =>
        pr.number === wanted.number &&
        (!wanted.repository || pr.repository?.toLowerCase() === wanted.repository.toLowerCase()),
    );
    return match ?? { number: wanted.number, repository: wanted.repository };
  }
  const candidates = wanted.repository
    ? known.filter((pr) => pr.repository?.toLowerCase() === wanted.repository!.toLowerCase())
    : known;
  const open = candidates.filter((pr) => !pr.state || pr.state === "open");
  if (open.length > 1) {
    return `Several open PRs are linked to this thread. Pass \`number:\` for one of ${open.map(pullRequestName).join(", ")}.`;
  }
  return open[0] ?? candidates[0] ?? "No PR is linked to this thread. Pass `number:` to choose one.";
}

/** Why the pull request cannot be merged at all, if the bot can already tell. */
export function mergeBlocker(pr: PullRequestTarget): string | undefined {
  if (pr.state && pr.state !== "open") return `it is already ${pr.state}`;
  if (pr.isDraft) return "it is still a draft";
  return undefined;
}

export function formatMergeConfirmation(pr: PullRequestTarget, method?: MergeMethod): string {
  const name = pullRequestName(pr);
  const title = (pr.title ?? "").replace(/\s+/g, " ").slice(0, 200);
  return [
    `🔀 **Merge ${pr.url ? `[${name}](<${pr.url}>)` : name}?**${method ? ` (${method})` : ""}`,
    ...(title ? [title] : []),
    "-# The agent checks it first and does not merge if a check is failing or still running, or if there are conflicts.",
  ].join("\n");
}

function describe(pr: PullRequestTarget): string {
  return `pull request #${pr.number}${pr.repository ? ` in ${pr.repository}` : ""}`;
}

export function buildMergeRequest(pr: PullRequestTarget, method?: MergeMethod): string {
  return [
    `Merge ${describe(pr)}${method ? ` using the ${method} method` : ""}.`,
    "Read its current state first. If it is a draft, has conflicts, or has checks that failed or are still running, do not merge it and tell me why.",
    "Otherwise merge exactly the commit you checked. Do not change anything else.",
  ].join(" ");
}

export function buildLogsRequest(pr: PullRequestTarget, check?: string): string {
  return `Read the CI logs of ${describe(pr)}${check ? `, only for the check "${check}"` : ""}. Tell me briefly which checks fail and why, and quote the lines that matter. Do not change anything.`;
}

export function buildRerunRequest(pr: PullRequestTarget, check?: string): string {
  return `Re-run ${check ? `the CI check "${check}"` : "the failing CI checks"} of ${describe(pr)}. Do not change anything else, and do not wait for the result.`;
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
