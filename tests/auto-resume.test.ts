import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectUsageLimit,
  parseDurationMs,
  parseNextClockTimeMs,
  parseResumeWhenInput,
} from "../src/discord/auto-resume.js";
import { buildSlashCommands } from "../src/discord/commands.js";
import { StateStore } from "../src/state/store.js";

describe("detectUsageLimit", () => {
  it("extracts exact epoch and window label from T3 Code Claude usage-limit itemId", () => {
    const res = detectUsageLimit(
      {
        thread: {
          latestRunId: "run:10",
          status: "failed",
        },
        items: [
          {
            itemId:
              "turn-item:provider:claudeAgent:native-item:usage-limit%3Aprovider-turn%3Aprovider%3AclaudeAgent%3Anative-turn%3Aturn%253Arun-attempt%253AkBrFoaaAYRSu_ont2s19d0%253A1%3Afive_hour%3A1798068000",
            runId: "run:10",
            type: "system_notice",
            title:
              "Claude usage limit reached. This turn is paused until the 5-hour limit resets in 4h 26m.",
            text: "Claude usage limit reached. This turn is paused until the 5-hour limit resets in 4h 26m.",
            updatedAt: "2026-12-23T18:54:33.627Z",
          },
          {
            itemId: "turn-item:msg",
            runId: "run:10",
            type: "assistant_message",
            text: "You've hit your 5-hour limit · resets 8:20pm (America/Santiago)",
            updatedAt: "2026-12-23T18:54:33.632Z",
          },
          {
            itemId: "turn-item:err",
            runId: "run:10",
            type: "error",
            title: "Usage limit reached",
            text: "Claude API rate limit reached. Try again later.",
            updatedAt: "2026-12-23T18:54:33.745Z",
          },
        ],
      },
      "Claude API rate limit reached. Try again later.",
    );

    expect(res.isUsageLimit).toBe(true);
    expect(res.resetAtMs).toBe(1798068000 * 1000);
    expect(res.windowLabel).toBe("5-hour limit");
  });

  it("falls back to relative duration anchored to item updatedAt", () => {
    const updatedAt = "2026-12-23T18:54:00.000Z";
    const res = detectUsageLimit({
      items: [
        {
          itemId: "notice:1",
          type: "system_notice",
          text: "Claude usage limit reached. This turn is paused until the 5-hour limit resets in 4h 26m.",
          updatedAt,
        },
      ],
    });

    expect(res.isUsageLimit).toBe(true);
    expect(res.windowLabel).toBe("5-hour limit");
    expect(res.resetAtMs).toBe(Date.parse(updatedAt) + (4 * 60 + 26) * 60_000);
  });

  it("falls back to clock time with explicit IANA timezone", () => {
    const res = detectUsageLimit({
      items: [
        {
          itemId: "msg:1",
          type: "assistant_message",
          text: "You've hit your 5-hour limit · resets 8:20pm (America/Santiago)",
          updatedAt: "2026-12-23T18:54:33.632Z",
        },
      ],
    });

    expect(res.isUsageLimit).toBe(true);
    // 20:20 America/Santiago (UTC-3 in December) === 23:20:00Z
    expect(res.resetAtMs).toBe(Date.parse("2026-12-23T23:20:00.000Z"));
  });

  it("detects usage limit even when no reset timestamp is present", () => {
    const res = detectUsageLimit(
      { items: [] },
      "Claude API rate limit reached. Try again later.",
    );
    expect(res.isUsageLimit).toBe(true);
    expect(res.resetAtMs).toBeUndefined();
  });

  it("returns isUsageLimit=false for unrelated failures", () => {
    const res = detectUsageLimit(
      {
        items: [
          {
            itemId: "err:1",
            type: "error",
            text: "Process exited with code 1",
          },
        ],
      },
      "Process exited with code 1",
    );
    expect(res.isUsageLimit).toBe(false);
    expect(res.resetAtMs).toBeUndefined();
  });
});

describe("parseDurationMs and parseResumeWhenInput", () => {
  it("parses compact and verbose durations", () => {
    expect(parseDurationMs("45m")).toBe(45 * 60_000);
    expect(parseDurationMs("4h26m")).toBe((4 * 60 + 26) * 60_000);
    expect(parseDurationMs("in 2 hours 15 mins")).toBe((2 * 60 + 15) * 60_000);
    expect(parseDurationMs("1d 2h")).toBe(26 * 3_600_000);
    expect(parseDurationMs("90s")).toBe(90_000);
    expect(parseDurationMs("tomorrow at noon")).toBeUndefined();
  });

  it("resolves clock times and rolls to the next day when already passed", () => {
    const anchor = Date.parse("2026-12-23T19:00:00.000Z"); // 16:00 in America/Santiago
    expect(parseNextClockTimeMs("8:20pm", anchor, "America/Santiago")).toBe(
      Date.parse("2026-12-23T23:20:00.000Z"),
    );
    expect(parseNextClockTimeMs("20:25", anchor, "America/Santiago")).toBe(
      Date.parse("2026-12-23T23:25:00.000Z"),
    );
    // 15:00 already passed at 16:00 local -> rolls to Dec 24 15:00 (18:00Z)
    expect(parseNextClockTimeMs("15:00", anchor, "America/Santiago")).toBe(
      Date.parse("2026-12-24T18:00:00.000Z"),
    );
  });

  it("handles duration, clock time, ISO timestamp, and invalid inputs in parseResumeWhenInput", () => {
    const now = Date.parse("2026-12-23T19:00:00.000Z");
    expect(parseResumeWhenInput("30m", now, "UTC").runAtMs).toBe(now + 30 * 60_000);
    expect(parseResumeWhenInput("20:30", now, "UTC").runAtMs).toBe(
      Date.parse("2026-12-23T20:30:00.000Z"),
    );
    expect(parseResumeWhenInput("2026-12-23T23:21:00Z", now, "UTC").runAtMs).toBe(
      Date.parse("2026-12-23T23:21:00.000Z"),
    );
    expect(parseResumeWhenInput("2026-12-23T18:00:00Z", now, "UTC").error).toContain("past");
    expect(parseResumeWhenInput("not-a-time", now, "UTC").error).toBeDefined();
  });
});

describe("StateStore scheduledResumes persistence", () => {
  it("persists, reloads, deletes, and cleans up scheduled resumes on unbind", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "t3-discode-resume-"));
    const stateFile = path.join(dir, "state.json");
    try {
      const store = new StateStore(stateFile);
      await store.load();
      await store.bindThread({
        discordThreadId: "disc-1",
        discordChannelId: "chan-1",
        t3ThreadId: "t3-1",
        lastReadPosition: 0,
        createdByUserId: "user-1",
      });

      await store.setScheduledResume({
        discordThreadId: "disc-1",
        t3ThreadId: "t3-1",
        environmentId: "env-1",
        runAt: "2026-12-23T23:21:00.000Z",
        prompt: "Continue!",
        requestedByUserId: "user-1",
        reason: "5-hour limit reset",
      });

      const reloaded = new StateStore(stateFile);
      await reloaded.load();
      expect(reloaded.listScheduledResumes()).toHaveLength(1);
      expect(reloaded.getScheduledResume("disc-1")?.runAt).toBe("2026-12-23T23:21:00.000Z");

      await reloaded.unbindThread("disc-1");
      expect(reloaded.getScheduledResume("disc-1")).toBeUndefined();
      expect(reloaded.listScheduledResumes()).toHaveLength(0);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("/resume slash command registration", () => {
  it("registers /resume with when, prompt, and cancel options", () => {
    const cmds = buildSlashCommands();
    const resume = cmds.find((c) => c.name === "resume");
    expect(resume).toBeDefined();
    const optNames = (resume?.options ?? []).map((o) => o.name);
    expect(optNames).toEqual(["when", "prompt", "cancel"]);
  });
});
