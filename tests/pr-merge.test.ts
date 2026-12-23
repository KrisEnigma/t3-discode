import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge } from "../src/discord/bridge.js";
import { buildSlashCommands } from "../src/discord/commands.js";
import { buildHelpText } from "../src/discord/help.js";
import { formatMergeConfirmation, mergeBlocker, type PullRequestState } from "../src/discord/pr-merge.js";

const pr: PullRequestState = {
  repository: "acme/app",
  number: 7,
  title: "Add export",
  state: "open",
  isDraft: false,
  headBranch: "export",
  baseBranch: "main",
  headSha: "abcdef1234567",
  mergeability: "mergeable",
  unresolvedThreads: 0,
  checks: { passed: 3, pending: 0, failed: [] },
};

describe("/pr merge", () => {
  it("only offers to merge what can be merged, and warns about failed checks", () => {
    expect(mergeBlocker(pr)).toBeUndefined();
    expect(mergeBlocker({ ...pr, state: "merged" })).toContain("already merged");
    expect(mergeBlocker({ ...pr, isDraft: true })).toContain("draft");
    expect(mergeBlocker({ ...pr, mergeability: "conflicting" })).toContain("conflicts");
    expect(mergeBlocker({ ...pr, headSha: undefined })).toBeDefined();
    expect(formatMergeConfirmation(pr)).not.toContain("⚠️");
    expect(formatMergeConfirmation({ ...pr, checks: { passed: 1, pending: 0, failed: ["lint"] } })).toContain(
      "1 failed check",
    );
  });

  it("merges only after the user's click, once, pinned to the commit that was shown", async () => {
    const mergePullRequest = vi.fn(async () => ({}));
    const bridge = Object.assign(Object.create(DiscordT3Bridge.prototype), {
      t3: { readPullRequest: vi.fn(async () => pr), mergePullRequest },
      store: { getThreadByDiscordId: () => undefined },
      config: {},
      prMergeDrafts: new Map(),
      pruneExpiredDrafts: vi.fn(),
    });
    const values: Record<string, unknown> = { number: 7, repository: "acme/app", method: "squash" };
    await bridge.cmdPr({
      deferReply: vi.fn(),
      editReply: vi.fn(),
      user: { id: "kris" },
      options: {
        getSubcommand: () => "merge",
        getString: (name: string) => values[name] ?? null,
        getInteger: (name: string) => values[name] ?? null,
      },
    });
    expect(mergePullRequest).not.toHaveBeenCalled();
    const [draftId] = [...bridge.prMergeDrafts.keys()];
    const click = (userId: string) =>
      bridge.handleMergeButton({
        customId: `t3_pr_merge:${draftId}`,
        user: { id: userId },
        update: vi.fn(),
        editReply: vi.fn(),
      });
    await click("someone-else");
    expect(mergePullRequest).not.toHaveBeenCalled();
    await click("kris");
    await click("kris");
    expect(mergePullRequest).toHaveBeenCalledOnce();
    expect(mergePullRequest).toHaveBeenCalledWith({
      number: 7,
      repository: "acme/app",
      expectedHeadSha: "abcdef1234567",
      method: "squash",
      environmentId: undefined,
    });
  });
});

describe("/help", () => {
  it("fits in one message and only names commands that exist", () => {
    for (const usageEnabled of [false, true]) {
      const text = buildHelpText({ usageEnabled });
      expect(text.length).toBeLessThan(2000);
      const names = buildSlashCommands({ usageEnabled }).map((command) => command.name);
      for (const [, name] of text.matchAll(/`\/([a-z]+)/g)) expect(names).toContain(name);
    }
  });
});
