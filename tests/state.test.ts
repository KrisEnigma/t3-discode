import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { StateStore } from "../src/state/store.js";

describe("StateStore", () => {
  it("persists and reloads thread bindings, channel projects, and event cursors", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "t3-discord-state-"));
    const stateFile = path.join(tmpDir, "state.json");

    try {
      const store = new StateStore(stateFile);
      await store.load();

      await store.setChannelProject("chan-1", "proj-1", "my-repo", "env-laptop", "laptop");
      await store.setCategoryEnvironment("cat-laptop", "env-laptop", "laptop");
      await store.bindThread({
        discordThreadId: "d-thread-1",
        discordChannelId: "chan-1",
        t3ThreadId: "t3-thread-1",
        t3ProjectId: "proj-1",
        t3ProjectTitle: "my-repo",
        environmentId: "env-laptop",
        environmentLabel: "laptop",
        lastReadPosition: 3,
        createdByUserId: "user-1",
      });
      await store.updateLastReadPosition("d-thread-1", 7);
      await store.setCursor("thread.run_settled", "cur-42");
      await store.setUserPreference("user-1", {
        providerInstanceId: "antigravity",
        model: "gemini-4-neon",
        effort: "high",
        interactionMode: "plan",
      });

      // Reload from disk in a fresh instance
      const reloaded = new StateStore(stateFile);
      await reloaded.load();

      expect(reloaded.getChannelProject("chan-1")).toMatchObject({
        t3ProjectId: "proj-1",
        environmentId: "env-laptop",
        environmentLabel: "laptop",
      });
      expect(reloaded.getCategoryEnvironment("cat-laptop")).toMatchObject({
        environmentId: "env-laptop",
        environmentLabel: "laptop",
      });
      expect(reloaded.getThreadByDiscordId("d-thread-1")?.lastReadPosition).toBe(7);
      expect(reloaded.getThreadByDiscordId("d-thread-1")?.environmentId).toBe("env-laptop");
      expect(reloaded.getThreadByT3Id("t3-thread-1")?.discordThreadId).toBe("d-thread-1");
      expect(reloaded.getCursor("thread.run_settled")).toBe("cur-42");
      expect(reloaded.getUserPreference("user-1")).toMatchObject({
        providerInstanceId: "antigravity",
        model: "gemini-4-neon",
        effort: "high",
        interactionMode: "plan",
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
