import type { Logger } from "../logger.js";
import type { AccessTokenProvider, T3McpClient } from "./client.js";

export type T3MilestoneEventType =
  | "thread.run_settled"
  | "thread.needs_input"
  | "thread.input_resolved";

export const SUBSCRIBED_EVENT_TYPES: readonly T3MilestoneEventType[] = [
  "thread.run_settled",
  "thread.needs_input",
  "thread.input_resolved",
] as const;

export interface T3MilestoneData {
  id: string;
  type: T3MilestoneEventType | string;
  occurredAt: string;
  projectId?: string;
  threadId?: string;
  parentThreadId?: string | null;
  isSubagentChild?: boolean;
  status?: string;
  runId?: string;
  inputKind?: "user_input" | "approval" | string;
  requestId?: string;
  error?: string;
  [key: string]: unknown;
}

export interface McpEventOccurrence {
  eventId: string;
  timestamp: string;
  cursor?: string;
  data: T3MilestoneData;
}

export interface McpEventsPollResult {
  events?: McpEventOccurrence[];
  nextCursor?: string;
  cursor?: string;
  hasMore?: boolean;
}

export interface EventCursorStore {
  getCursor(eventType: string): string | undefined;
  setCursor(eventType: string, cursor: string): Promise<void>;
}

export type MilestoneHandler = (eventType: T3MilestoneEventType, occurrence: McpEventOccurrence) => Promise<void> | void;

/**
 * Parses an incremental SSE chunk stream and yields complete `data:` payloads.
 */
export async function* iterateSsePayloads(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentData: string[] = [];

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const rawLine = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

        if (line.startsWith("data:")) {
          currentData.push(line.slice(5).trimStart());
        } else if (line === "") {
          if (currentData.length > 0) {
            yield currentData.join("\n");
            currentData = [];
          }
        }
        newlineIdx = buffer.indexOf("\n");
      }
    }
    if (currentData.length > 0) {
      yield currentData.join("\n");
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Consumes T3 Code's MCP Events (SEP-3415 / `io.modelcontextprotocol/events`).
 * Prefers `events/stream` (SSE push) per event type with automatic reconnect and
 * `events/poll` fallback if streaming is unavailable.
 */
export class T3McpEventSubscriber {
  private abortController: AbortController | null = null;
  private readonly seenEventIds = new Set<string>();
  private readonly maxSeenIds = 2_000;
  private running = false;

  constructor(
    private readonly client: T3McpClient,
    private readonly getAccessToken: AccessTokenProvider,
    private readonly cursors: EventCursorStore,
    private readonly onEvent: MilestoneHandler,
    private readonly logger: Logger,
    private readonly fallbackPollIntervalMs = 10_000,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.abortController = new AbortController();

    let availableTypes = new Set<string>(SUBSCRIBED_EVENT_TYPES);
    try {
      const listed = await this.client.rawRpc<{ events?: Array<{ name: string }> }>("events/list", {});
      if (Array.isArray(listed?.events) && listed.events.length > 0) {
        availableTypes = new Set(listed.events.map((e) => e.name));
        this.logger.info("Discovered T3 Code MCP Events", {
          count: listed.events.length,
          subscribed: SUBSCRIBED_EVENT_TYPES.filter((t) => availableTypes.has(t)),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("Method not found") || msg.includes("-32601")) {
        this.logger.info(
          "T3 Code server does not enable MCP Events on this build; using active-turn polling for live thread updates",
        );
        return;
      }
      this.logger.warn("MCP events/list failed; will attempt fallback polling", {
        error: msg,
      });
    }

    for (const eventType of SUBSCRIBED_EVENT_TYPES) {
      if (!availableTypes.has(eventType)) continue;
      void this.runEventLoop(eventType, this.abortController.signal);
    }
  }

  stop(): void {
    this.running = false;
    this.abortController?.abort();
    this.abortController = null;
  }

  private rememberEventId(id: string): boolean {
    if (this.seenEventIds.has(id)) return false;
    this.seenEventIds.add(id);
    if (this.seenEventIds.size > this.maxSeenIds) {
      const oldest = this.seenEventIds.values().next().value;
      if (oldest) this.seenEventIds.delete(oldest);
    }
    return true;
  }

  private async dispatchOccurrence(
    eventType: T3MilestoneEventType,
    occ: McpEventOccurrence,
  ): Promise<void> {
    if (!occ?.eventId || !occ?.data) return;
    if (!this.rememberEventId(occ.eventId)) return;
    if (occ.cursor) {
      await this.cursors.setCursor(eventType, occ.cursor);
    }
    try {
      await this.onEvent(eventType, occ);
    } catch (err) {
      this.logger.error("Error handling T3 milestone event", {
        eventType,
        eventId: occ.eventId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async pollOnce(eventType: T3MilestoneEventType): Promise<number> {
    const cursor = this.cursors.getCursor(eventType);
    const result = await this.client.rawRpc<McpEventsPollResult>("events/poll", {
      event: eventType,
      arguments: { includeSubagentChildren: false },
      ...(cursor ? { cursor } : { maxAgeMs: 60_000 }),
      maxEvents: 100,
    });
    const events = result?.events ?? [];
    for (const occ of events) {
      await this.dispatchOccurrence(eventType, occ);
    }
    const nextCursor = result?.nextCursor ?? result?.cursor;
    if (nextCursor) {
      await this.cursors.setCursor(eventType, nextCursor);
    }
    return events.length;
  }

  private async runEventLoop(eventType: T3MilestoneEventType, signal: AbortSignal): Promise<void> {
    let backoffMs = 1_500;
    let streamSupported = true;

    while (!signal.aborted) {
      try {
        if (streamSupported) {
          await this.consumeStream(eventType, signal);
          backoffMs = 1_500;
        } else {
          await this.pollOnce(eventType);
          await sleep(this.fallbackPollIntervalMs, signal);
        }
      } catch (err) {
        if (signal.aborted) break;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("Method not found") || msg.includes("405") || msg.includes("501")) {
          this.logger.warn(`MCP events/stream unavailable for ${eventType}; switching to events/poll`, {
            error: msg,
          });
          streamSupported = false;
          continue;
        }
        this.logger.warn(`MCP event stream disconnected for ${eventType}; reconnecting`, {
          backoffMs,
          error: msg,
        });
        await sleep(backoffMs, signal);
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
    }
  }

  private async consumeStream(eventType: T3MilestoneEventType, signal: AbortSignal): Promise<void> {
    const cursor = this.cursors.getCursor(eventType);
    const token = await this.getAccessToken();
    const res = await this.fetchImpl(this.client.mcpUrl, {
      method: "POST",
      headers: this.client.buildHeaders(token, {
        Accept: "text/event-stream",
        "mcp-method": "events/stream",
      }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: `stream-${eventType}-${Date.now()}`,
        method: "events/stream",
        params: {
          event: eventType,
          arguments: { includeSubagentChildren: false },
          ...(cursor ? { cursor } : {}),
        },
      }),
      signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`events/stream HTTP ${res.status}: ${body.slice(0, 200)}`);
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") || !res.body) {
      const text = await res.text().catch(() => "");
      throw new Error(`events/stream returned non-SSE response (${contentType}): ${text.slice(0, 200)}`);
    }

    this.logger.debug(`MCP events/stream connected for ${eventType}`);
    for await (const payload of iterateSsePayloads(res.body, signal)) {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(payload) as Record<string, unknown>;
      } catch {
        continue;
      }

      // SEP-3415 notifications: notifications/events/event or notifications/events/terminated
      const method = typeof msg.method === "string" ? msg.method : undefined;
      if (method === "notifications/events/terminated") {
        this.logger.warn(`MCP event stream terminated for ${eventType}`);
        return;
      }
      if (method && method.includes("events")) {
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const occ = (params.event ?? params) as McpEventOccurrence;
        if (occ && typeof occ.eventId === "string" && occ.data) {
          await this.dispatchOccurrence(eventType, occ);
        }
        const nextCursor = typeof params.cursor === "string" ? params.cursor : undefined;
        if (nextCursor) {
          await this.cursors.setCursor(eventType, nextCursor);
        }
      } else if ("error" in msg && msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { message?: string };
        throw new Error(errObj.message ?? "MCP stream RPC error");
      }
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
