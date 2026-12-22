import { describe, expect, it } from "vitest";
import { computeSafeActivityCursor, formatCompactToolLine } from "../src/discord/bridge.js";
import { buildSlashCommands } from "../src/discord/commands.js";
import { Logger } from "../src/logger.js";
import { extractToolPayload, parseMcpHttpBody, T3McpClient } from "../src/mcp/client.js";
import { iterateSsePayloads } from "../src/mcp/events.js";

describe("MCP client & SSE helpers", () => {
  it("parses JSON and SSE MCP responses", () => {
    const jsonRes = parseMcpHttpBody("application/json", JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }));
    expect(jsonRes.result).toEqual({ ok: true });

    const sseBody = [
      "event: message",
      'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}',
      "",
      "event: message",
      'data: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"t3_project_list"}]}}',
      "",
    ].join("\n");
    const sseRes = parseMcpHttpBody("text/event-stream", sseBody);
    expect(sseRes.result).toEqual({ tools: [{ name: "t3_project_list" }] });
  });

  it("extracts tool payloads and throws on isError", () => {
    expect(
      extractToolPayload({ content: [{ type: "text", text: '{"projects":[{"id":"p1"}]}' }] }),
    ).toEqual({ projects: [{ id: "p1" }] });

    expect(() =>
      extractToolPayload({ isError: true, content: [{ type: "text", text: "Access denied" }] }),
    ).toThrow("Access denied");
  });

  it("streams SSE payloads incrementally", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"a":1}\n\ndata: {"b":'));
        controller.enqueue(encoder.encode("2}\n\n"));
        controller.close();
      },
    });
    const out: string[] = [];
    for await (const payload of iterateSsePayloads(stream)) {
      out.push(payload);
    }
    expect(out).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("initializes MCP session and calls tools with Mcp-Session-Id", async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenHeaders.push(headers);
      const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "t3", version: "0.1" } },
          }),
          { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "sess-123" } },
        );
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: JSON.stringify({ projects: [{ id: "p1", title: "Demo" }] }) }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const client = new T3McpClient("http://127.0.0.1:3773/mcp", async () => "tok", new Logger("error"), mockFetch);
    const projects = await client.listProjects();
    expect(projects).toEqual([{ id: "p1", title: "Demo" }]);
    expect(client.getSessionId()).toBe("sess-123");
    // Final tools/call request must carry Mcp-Session-Id
    expect(seenHeaders[seenHeaders.length - 1]?.["Mcp-Session-Id"]).toBe("sess-123");
  });

  it("calls t3_thread_update for rename and regenerate_title", async () => {
    const toolCalls: Array<{ name?: string; arguments?: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "t3", version: "0.1" } },
          }),
          { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "sess-456" } },
        );
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }
      toolCalls.push(body.params ?? {});
      const title =
        body.params?.arguments?.action === "rename"
          ? String(body.params.arguments.title)
          : "Auto-generated thread title";
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: JSON.stringify({ title }) }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const client = new T3McpClient("http://127.0.0.1:3773/mcp", async () => "tok", new Logger("error"), mockFetch);
    const regen = await client.updateThread({
      threadId: "t-1",
      action: "regenerate_title",
      environmentId: "env-1",
    });
    expect(regen.title).toBe("Auto-generated thread title");

    const renamed = await client.updateThread({
      threadId: "t-1",
      action: "rename",
      title: "Custom Title",
    });
    expect(renamed.title).toBe("Custom Title");

    expect(toolCalls).toEqual([
      {
        name: "t3_thread_update",
        arguments: { threadId: "t-1", action: "regenerate_title", environmentId: "env-1" },
      },
      {
        name: "t3_thread_update",
        arguments: { threadId: "t-1", action: "rename", title: "Custom Title" },
      },
    ]);

    const renameCmd = buildSlashCommands().find((c) => c.name === "rename");
    expect(renameCmd).toBeDefined();
    expect(renameCmd?.options?.map((o) => o.name)).toEqual(["title"]);
  });

  it("calls new T3 MCP tools (search, force_stop, fork, schedules, PRs, worktrees, capabilities refresh/search)", async () => {
    const toolCalls: Array<{ name?: string; arguments?: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "t3", version: "0.1" } },
          }),
          { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "sess-789" } },
        );
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }
      toolCalls.push(body.params ?? {});
      const name = body.params?.name;
      const payload =
        name === "t3_thread_search"
          ? { matches: [{ threadId: "t-match", title: "Found", source: "title" }] }
          : name === "t3_thread_transfer"
            ? { threadId: "t-forked", title: "Forked" }
            : name === "list_scheduled_tasks"
              ? { tasks: [{ scheduledTaskId: "sch-1", title: "Daily", enabled: true }] }
              : name === "list_thread_pull_requests"
                ? { pullRequests: [{ number: 42, repository: "org/repo", state: "open" }] }
                : name === "t3_worktree_list"
                  ? { refs: [{ name: "origin/main", isRemote: true }] }
                  : { ok: true };
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const client = new T3McpClient("http://127.0.0.1:3773/mcp", async () => "tok", new Logger("error"), mockFetch);
    await client.getCapabilities({ environmentId: "env-laptop", refresh: true, search: "helium" });
    const matches = await client.searchThreads({ query: "helium", environmentId: "env-laptop" });
    await client.forceStopThread("t-1", "run-1", "env-laptop");
    const forked = await client.forkThread({ threadId: "t-1", title: "Forked", environmentId: "env-laptop" });
    const tasks = await client.listScheduledTasks({ environmentId: "env-laptop" });
    const prs = await client.listThreadPullRequests({ threadId: "t-1", environmentId: "env-laptop" });
    const refs = await client.listWorktrees({ threadId: "t-1", environmentId: "env-laptop" });

    expect(matches[0]?.threadId).toBe("t-match");
    expect(forked.threadId).toBe("t-forked");
    expect(tasks[0]?.scheduledTaskId).toBe("sch-1");
    expect(prs[0]?.number).toBe(42);
    expect(refs[0]?.name).toBe("origin/main");
    expect(toolCalls.map((c) => c.name)).toEqual([
      "orchestrator_capabilities",
      "t3_thread_search",
      "t3_thread_force_stop",
      "t3_thread_transfer",
      "list_scheduled_tasks",
      "list_thread_pull_requests",
      "t3_worktree_list",
    ]);
    expect(toolCalls[0]?.arguments).toEqual({
      environmentId: "env-laptop",
      refresh: true,
      search: "helium",
    });

    const cmds = buildSlashCommands();
    expect(cmds.map((c) => c.name)).toEqual(
      expect.arrayContaining(["fork", "schedules", "pr", "project", "mcps"]),
    );
    expect(cmds.find((c) => c.name === "threads")?.options?.some((o) => o.name === "query")).toBe(true);
    expect(cmds.find((c) => c.name === "send")?.options?.some((o) => o.name === "fresh_context")).toBe(true);
    expect(cmds.find((c) => c.name === "stop")?.options?.some((o) => o.name === "force")).toBe(true);
  });

  it("paginates t3_thread_read across hasMore/nextPosition pages and computes safe live activityCursor", async () => {
    const readArgs: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "t3", version: "0.1" } },
          }),
          { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "sess-pag" } },
        );
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }
      const args = body.params?.arguments ?? {};
      readArgs.push(args);
      const afterPos = Number(args.afterPosition ?? -1);
      const payload =
        afterPos === 132
          ? {
              thread: { threadId: "t-long", status: "running" },
              items: [
                { position: 133, type: "reasoning", status: "completed", text: "Thought 1" },
                { position: 134, type: "command_execution", status: "completed", text: "$ rg foo" },
              ],
              hasMore: true,
              nextPosition: 134,
            }
          : {
              thread: { threadId: "t-long", status: "running" },
              items: [
                { position: 135, type: "reasoning", status: "completed", text: "Thought 2" },
                { position: 136, type: "command_execution", status: "completed", text: "$ rg bar" },
                { position: 137, type: "dynamic_tool", status: "in_progress", text: "reading" },
              ],
              hasMore: false,
              nextPosition: 137,
            };
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const client = new T3McpClient("http://127.0.0.1:3773/mcp", async () => "tok", new Logger("error"), mockFetch);
    const merged = await client.readThreadAllAfter({
      threadId: "t-long",
      view: "activity",
      afterPosition: 132,
      limit: 50,
      maxCharsPerItem: 2500,
    });
    expect(readArgs.map((a) => a.afterPosition)).toEqual([132, 134]);
    expect(merged.items?.map((i) => i.position)).toEqual([133, 134, 135, 136, 137]);

    // Safe cursor advances to 135 (completed reasoning closing 134), NOT into trailing tool burst 136..137
    const nextCursor = computeSafeActivityCursor(merged, 132, {
      deliveredAssistantKeys: new Set(),
      deliveredAssistantPositions: new Set(),
    });
    expect(nextCursor).toBe(135);

    // Never advances past an undelivered assistant message
    const withUndeliveredAssistant = {
      items: [
        { position: 136, type: "reasoning", status: "completed", text: "Thought" },
        { position: 137, itemId: "a-1", type: "assistant_message", status: "completed", text: "Final reply" },
        { position: 138, type: "checkpoint", status: "completed", text: "[]" },
      ],
    };
    expect(
      computeSafeActivityCursor(withUndeliveredAssistant, 135, {
        deliveredAssistantKeys: new Set(),
        deliveredAssistantPositions: new Set(),
      }),
    ).toBe(136);
    expect(
      computeSafeActivityCursor(withUndeliveredAssistant, 135, {
        deliveredAssistantKeys: new Set(["a-1"]),
        deliveredAssistantPositions: new Set([137]),
      }),
    ).toBe(138);

    // Generic "Ran command" title falls back to commandInput or `$ ...` text line
    expect(
      formatCompactToolLine({
        kind: "command_execution",
        title: "Ran command",
        commandInput: "npm run check && npm test",
        text: "$ npm run check && npm test\nCommand exited with code 0.",
      }),
    ).toBe("💻 `npm run check && npm test`");
    expect(
      formatCompactToolLine({
        kind: "command_execution",
        title: "Ran command",
        text: "$ rg -n historyCheck scripts/example-bot.mjs\nCommand exited with code 0.",
      }),
    ).toBe("💻 `rg -n historyCheck scripts/example-bot.mjs`");
  });
});
