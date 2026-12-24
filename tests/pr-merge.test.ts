import { describe, expect, it, vi } from "vitest";
import { DiscordT3Bridge } from "../src/discord/bridge.js";
import { buildSlashCommands } from "../src/discord/commands.js";
import { buildHelpText } from "../src/discord/help.js";
import { mergeBlocker, pickPullRequest } from "../src/discord/pr-merge.js";

const linked = { repository: "acme/app", number: 7, title: "Add export", state: "open" };

function setup(sub: string, values: Record<string, unknown> = {}, prs: unknown[] = [linked]) {
  const askAgent = vi.fn(async () => {});
  const editReply = vi.fn();
  const bridge = Object.assign(Object.create(DiscordT3Bridge.prototype), {
    t3: { listThreadPullRequests: vi.fn(async () => prs) },
    store: { getThreadByDiscordId: () => ({ t3ThreadId: "t-1" }) },
    prMergeDrafts: new Map(),
    pruneExpiredDrafts: vi.fn(),
    askAgent,
  });
  const run = () =>
    bridge.cmdPr({
      deferReply: vi.fn(),
      editReply,
      user: { id: "kris" },
      channelId: "d-1",
      channel: null,
      options: {
        getSubcommand: () => sub,
        getString: (name: string) => values[name] ?? null,
        getInteger: (name: string) => values[name] ?? null,
      },
    });
  return { bridge, askAgent, editReply, run };
}

describe("/pr", () => {
  it("picks the linked pull request, and asks when that is unclear", () => {
    const other = { repository: "acme/app", number: 8, state: "open" };
    expect(pickPullRequest([{ ...other, state: "merged" }, linked], {})).toBe(linked);
    expect(pickPullRequest([linked, other], { number: 8 })).toBe(other);
    expect(pickPullRequest([linked], { number: 7, repository: "acme/site" })).toEqual({
      number: 7,
      repository: "acme/site",
    });
    expect(pickPullRequest([linked, other], {})).toContain("Several open PRs");
    expect(pickPullRequest([], {})).toContain("No PR is linked");
  });

  it("does not offer to merge a draft or a merged pull request", async () => {
    expect(mergeBlocker(linked)).toBeUndefined();
    expect(mergeBlocker({ ...linked, isDraft: true })).toContain("draft");
    const { bridge, editReply, run } = setup("merge", {}, [{ ...linked, state: "merged" }]);
    await run();
    expect(editReply).toHaveBeenCalledWith("Can't merge acme/app#7: it is already merged.");
    expect(bridge.prMergeDrafts.size).toBe(0);
  });

  it("asks the agent to merge only after the user's click, once", async () => {
    const { bridge, askAgent, run } = setup("merge", { method: "squash" });
    await run();
    const [draftId] = [...bridge.prMergeDrafts.keys()];
    const click = (userId: string) =>
      bridge.handleMergeButton({
        customId: `t3_pr_merge:${draftId}`,
        user: { id: userId },
        update: vi.fn(),
        editReply: vi.fn(),
      });
    await click("someone-else");
    expect(askAgent).not.toHaveBeenCalled();
    await click("kris");
    await click("kris");
    expect(askAgent).toHaveBeenCalledOnce();
    const message = (askAgent.mock.calls[0] as unknown[])[2];
    expect(message).toContain("#7 in acme/app using the squash method");
  });

  it("does not merge after Cancel", async () => {
    const { bridge, askAgent, run } = setup("merge");
    await run();
    const [draftId] = [...bridge.prMergeDrafts.keys()];
    for (const prefix of ["t3_pr_mcancel:", "t3_pr_merge:"]) {
      await bridge.handleMergeButton({
        customId: `${prefix}${draftId}`,
        user: { id: "kris" },
        update: vi.fn(),
        editReply: vi.fn(),
      });
    }
    expect(askAgent).not.toHaveBeenCalled();
  });

  it("passes logs and re-runs to the agent", async () => {
    for (const sub of ["logs", "rerun"]) {
      const { askAgent, run } = setup(sub, { check: "lint" });
      await run();
      const message = (askAgent.mock.calls[0] as unknown[])[2];
      expect(message).toContain('"lint"');
      expect(message).toContain("#7 in acme/app");
    }
  });
});

describe("/help", () => {
  it("fits in one message and only names commands that exist", () => {
    for (const usageEnabled of [false, true]) {
      const text = buildHelpText({ usageEnabled, updateEnabled: usageEnabled });
      expect(text.length).toBeLessThan(2000);
      const names = buildSlashCommands({ usageEnabled, updateEnabled: usageEnabled }).map((command) => command.name);
      for (const [, name] of text.matchAll(/`\/([a-z]+)/g)) expect(names).toContain(name);
    }
  });
});
