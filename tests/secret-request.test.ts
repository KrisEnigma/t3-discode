import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { computeSafeActivityCursor, DiscordT3Bridge, extractTraceItems } from "../src/discord/bridge.js";
import { buildSecretWriteCommands } from "../src/discord/remote-files.js";
import {
  buildSecretRequestModal,
  buildSecretRequestRow,
  extractSecretRequests,
  formatSecretAnswer,
  formatSecretRequestCard,
  readSecretRequestValues,
} from "../src/discord/secret-request.js";
import type { T3ThreadReadResult } from "../src/mcp/client.js";

function thread(input: Record<string, unknown>, status: string, outcome = "pending"): T3ThreadReadResult {
  return {
    items: [
      {
        itemId: "tool-1",
        position: 10,
        type: "dynamic_tool",
        status: "running",
        text: JSON.stringify({ toolName: "mcp__t3-code__request_secret", input }),
      },
      {
        itemId: "secret-1",
        position: 11,
        type: "secret_request",
        status,
        title: String(input.label),
        text: `Asked the user for ${String(input.label)}: ${outcome}.`,
      },
    ],
  };
}

const single = { label: "API key", reason: "Call the API", url: "https://example.com/keys" };
const many = (count: number) => ({
  label: "Login",
  reason: "Sign in",
  fields: Array.from({ length: count }, (_, i) => ({ name: `f_${i}`, label: `Field ${i}` })),
});

describe("secret requests", () => {
  it("reads a waiting request with the reason and page from the tool call", () => {
    const [request] = extractSecretRequests(thread(single, "waiting"));
    expect(request).toMatchObject({ itemId: "secret-1", state: "waiting", ...single });
    expect(request!.fields).toHaveLength(1);
    const card = formatSecretRequestCard(request!, "<@1> ");
    expect(card).toContain("<@1> **Agent needs a secret**");
    expect(card).toContain("Call the API");
    expect(buildSecretRequestRow("d1", request!.url).components).toHaveLength(3);
  });

  it("still asks when the tool call cannot be read", () => {
    const readRes = thread(single, "waiting");
    readRes.items![0]!.text = '{"toolName":"mcp__t3-code__request_secret","input":{"lab';
    const [request] = extractSecretRequests(readRes);
    expect(request).toMatchObject({ state: "waiting", label: "API key", reason: undefined });
    expect(buildSecretRequestRow("d1", request!.url).components).toHaveLength(2);
  });

  it("maps finished requests, and never links to a non-web page", () => {
    const state = (status: string, outcome: string) =>
      extractSecretRequests(thread(single, status, outcome))[0]!.state;
    expect(state("completed", "saved")).toBe("saved");
    expect(state("completed", "declined")).toBe("declined");
    expect(state("cancelled", "cancelled")).toBe("closed");
    const odd = extractSecretRequests(thread({ ...single, url: "javascript:alert(1)" }, "waiting"));
    expect(odd[0]!.url).toBeUndefined();
  });

  it("uses one input per value and reports missing required ones", () => {
    const input = many(2);
    Object.assign(input.fields[1]!, { optional: true });
    const [request] = extractSecretRequests(thread(input, "waiting"));
    expect(buildSecretRequestModal("d1", request!).toJSON().components).toHaveLength(2);
    expect(readSecretRequestValues(request!, (id) => (id === "f0" ? "a b " : ""))).toEqual({
      values: [{ name: "f_0", value: "a b " }],
      missing: [],
    });
    expect(readSecretRequestValues(request!, () => "").missing).toEqual(["f_0"]);
  });

  it("falls back to one box above Discord's five inputs", () => {
    const [request] = extractSecretRequests(thread(many(6), "waiting"));
    expect(buildSecretRequestModal("d1", request!).toJSON().components).toHaveLength(1);
    const { values, missing } = readSecretRequestValues(request!, () => "f_0=x=y\nf_1=z\nf_2=");
    expect(values).toEqual([
      { name: "f_0", value: "x=y" },
      { name: "f_1", value: "z" },
    ]);
    expect(missing).toEqual(["f_2", "f_3", "f_4", "f_5"]);
  });

  it("gives the agent paths, not values", () => {
    const text = formatSecretAnswer("API key", [{ name: "value", path: "/data/secret.txt" }]);
    expect(text).toContain("/data/secret.txt");
    expect(text).toContain("do not ask again");
    expect(text).toContain("continue where you left off");
  });

  it("holds the activity cursor only while a request is open", () => {
    const state = {
      deliveredAssistantKeys: new Set<string>(),
      deliveredAssistantPositions: new Set<number>(),
    };
    const read = (status: string): T3ThreadReadResult => ({
      items: [
        { itemId: "s", position: 1, type: "secret_request", status },
        { itemId: "r", position: 2, type: "reasoning", status: "completed" },
      ],
    });
    expect(computeSafeActivityCursor(read("waiting"), 0, state)).toBe(0);
    expect(computeSafeActivityCursor(read("cancelled"), 0, state)).toBe(2);
  });

  it("saves a remote secret from stdin to a private file", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "t3-secret-"));
    try {
      const { posix } = buildSecretWriteCommands("secret-1.txt");
      const value = "p$(id)'\"\\ ñ\n";
      const out = execFileSync("sh", ["-c", posix], { input: value, env: { ...process.env, HOME: home } });
      const file = out.toString();
      expect(file).toBe(path.join(home, ".t3-discode/secrets/secret-1.txt"));
      expect(fs.readFileSync(file, "utf8")).toBe(value);
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(() => buildSecretWriteCommands("a;b")).toThrow();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("sends a typed message past an open secret request instead of leaving it waiting", async () => {
    const sendMessage = vi.fn(async (_params: { mode?: string }) => ({ status: "queued" }));
    const edit = vi.fn(async () => undefined);
    const card = {
      id: "c",
      t3ThreadId: "t",
      request: { itemId: "s", label: "Key", state: "waiting" },
      message: { edit },
    };
    const bridge = Object.assign(Object.create(DiscordT3Bridge.prototype), {
      t3: { sendMessage },
      secretCards: new Map([["c", card]]),
      restartMessages: new Map(),
    });
    const send = (threadId: string, mode: string) =>
      bridge.sendUserMessage({ threadId, message: "hi", mode });
    const modes = () => sendMessage.mock.calls.map(([params]) => params.mode);

    await send("other", "auto");
    await send("t", "queue");
    expect(modes()).toEqual(["auto", "queue"]);
    expect(edit).not.toHaveBeenCalled();

    sendMessage.mockRejectedValueOnce(new Error("no active turn"));
    await send("t", "auto");
    expect(modes().slice(2)).toEqual(["restart", "auto"]);
    expect(card.request.state).toBe("closed");
    expect(edit).toHaveBeenCalledOnce();

    await send("t", "auto");
    expect(modes().at(-1)).toBe("auto");
  });

  it("does not treat a message that restarted the turn as a queued one", async () => {
    const bridge = Object.assign(Object.create(DiscordT3Bridge.prototype), {
      t3: { sendMessage: vi.fn(async () => ({ status: "running" })) },
      restartMessages: new Map(),
    });
    await bridge.sendByRestart({ threadId: "t", message: "first" });
    await bridge.sendByRestart({ threadId: "t", message: "second " });
    const user = (text: string) => ({
      type: "user_message",
      text: `[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\n\n${text}`,
    });
    expect(bridge.restartedTurn("t", user("first"))).toBe(true);
    expect(bridge.restartedTurn("t", user("second"))).toBe(true);
    expect(bridge.restartedTurn("t", user("queued earlier"))).toBe(false);
    expect(bridge.restartedTurn("other", user("first"))).toBe(false);
    expect(bridge.restartedTurn("t", { ...user("first"), type: "assistant_message" })).toBe(false);
  });
});

describe("turns that wait for an answer", () => {
  it("keeps what was already posted when the turn resumes", () => {
    const posted = { thinkingMessages: new Map([["k", []]]), activityCursor: 7, statusMessage: {} };
    const bridge = Object.assign(Object.create(DiscordT3Bridge.prototype), {
      activeTurns: new Map([["t", posted]]),
      pausedTurns: new Map(),
      config: { activePollIntervalMs: 60_000 },
      refreshOpsDashboard: vi.fn(),
    });
    bridge.pauseActiveTurnTracker("t");
    expect(bridge.activeTurns.size).toBe(0);
    bridge.startActiveTurnTracker(
      { t3ThreadId: "t", discordThreadId: "d", lastReadPosition: 3 },
      { sendTyping: vi.fn(async () => undefined) },
    );
    const resumed = bridge.activeTurns.get("t");
    clearInterval(resumed.timer);
    expect(resumed.thinkingMessages).toBe(posted.thinkingMessages);
    expect(resumed.activityCursor).toBe(7);
    expect(resumed.statusMessage).toBeUndefined();
    expect(bridge.pausedTurns.size).toBe(0);
  });

  it("does not repeat a tool that ran after the answer", () => {
    const tool = (itemId: string, position: number, toolName: string) => ({
      itemId, position, type: "dynamic_tool", status: "completed", text: JSON.stringify({ toolName }),
    });
    const items = [
      tool("a", 1, "AskUserQuestion"),
      { itemId: "q", position: 2, type: "user_input_request", status: "completed", text: "{}" },
      { itemId: "u", position: 3, type: "user_message", status: "completed", text: "Dog" },
      tool("b", 4, "Other"),
    ];
    const cursor = computeSafeActivityCursor({ items }, 0, {
      deliveredAssistantKeys: new Set(),
      deliveredAssistantPositions: new Set(),
    });
    const keys = (after: number) => extractTraceItems({ items }, after).map((item) => item.key);
    expect(keys(0)).toHaveLength(2);
    expect(keys(cursor)).toEqual([keys(0)[1]]);
  });
});
