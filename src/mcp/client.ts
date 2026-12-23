import crypto from "node:crypto";
import type { Logger } from "../logger.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolCallResult {
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface T3EnvironmentLink {
  environmentId: string;
  label: string;
  status: string;
  access?: string;
  expiresAt?: string | null;
  lastError?: string | null;
}

export interface T3EnvironmentLinksResult {
  environmentId?: string;
  links: T3EnvironmentLink[];
}

export interface T3EnvironmentReadResult {
  environmentId?: string;
  label?: string;
  hostname?: string;
  serverVersion?: string;
  platform?:
    | string
    | {
        os?: string;
        arch?: string;
        machine?: string;
      };
  machine?: {
    cpuCount?: number;
    cpuUsedPercent?: number;
    cpuPercent?: number;
    loadAvg1m?: number;
    memoryAvailableGb?: number;
    memoryTotalGb?: number;
    memoryUsedPercent?: number;
    memoryFreeMb?: number;
    memoryTotalMb?: number;
    diskFreeGb?: number;
    pressure?: {
      memory?: string;
      cpu?: string;
      io?: string;
      disk?: string;
    };
    activeRuns?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface T3Project {
  id: string;
  title: string;
  workspaceRoot?: string;
  archived?: boolean;
  pinned?: boolean;
  defaultModelSelection?: {
    instanceId: string;
    model: string;
    options?: Record<string, unknown> | Array<{ id: string; value: unknown }>;
  };
}

export interface T3PendingBackgroundTask {
  taskId?: string;
  kind?: string;
  description?: string;
  childThreadId?: string;
}

export interface T3ThreadSummary {
  threadId: string;
  id?: string;
  projectId?: string;
  title?: string;
  status?: string;
  link?: string;
  updatedAt?: string;
  createdAt?: string;
  providerInstanceId?: string;
  model?: string;
  waitingForInput?: boolean;
  needsInput?: boolean;
  pendingRequestCount?: number;
  pendingBackgroundTasks?: T3PendingBackgroundTask[];
  itemCount?: number;
}

export interface T3ThreadMessageItem {
  id?: string;
  itemId?: string;
  runId?: string;
  position?: number;
  role?: string;
  kind?: string;
  type?: string;
  text?: string;
  content?: string;
  textTruncated?: boolean;
  nextTextOffset?: number;
  createdAt?: string;
  status?: string;
  [key: string]: unknown;
}

export interface T3ThreadRun {
  runId?: string;
  id?: string;
  ordinal?: number;
  status?: string;
  providerInstanceId?: string;
  model?: string;
  error?: string;
  startedAt?: string | null;
  completedAt?: string | null;
}

export interface T3ThreadReadResult {
  thread?: {
    threadId?: string;
    projectId?: string;
    parentThreadId?: string | null;
    isSubagentChild?: boolean;
    delegatedByThreadId?: string | null;
    title?: string;
    status?: string;
    link?: string;
    activeRunId?: string | null;
    latestRunId?: string | null;
    providerInstanceId?: string;
    model?: string;
    runtimeMode?: string;
    interactionMode?: string;
    pendingRequestCount?: number;
    pendingQuestionRequestIds?: string[];
    pendingBackgroundTasks?: T3PendingBackgroundTask[];
  };
  threadId?: string;
  title?: string;
  status?: string;
  link?: string;
  items?: T3ThreadMessageItem[];
  messages?: T3ThreadMessageItem[];
  nextPosition?: number;
  hasMore?: boolean;
  earlierPosition?: number;
  recentRuns?: T3ThreadRun[];
  runs?: T3ThreadRun[];
  [key: string]: unknown;
}

export interface T3ProviderCapability {
  providerInstanceId: string;
  driverKind?: string;
  displayName?: string;
  models?: Array<{
    id: string;
    label?: string;
    favorite?: boolean;
    options?: Array<{ id: string; values?: unknown[]; default?: unknown }>;
  }>;
  omittedModels?: number;
  constraints?: string[];
  runtimeModes?: string[];
}

export interface T3CapabilitiesResult {
  providers?: T3ProviderCapability[];
  runtimeMode?: string;
  interactionMode?: string;
  [key: string]: unknown;
}

export interface T3PendingRequest {
  requestId?: string;
  id?: string;
  kind?: string;
  prompt?: string;
  question?: string;
  questions?: Array<{
    id?: string;
    header?: string;
    question?: string;
    options?: Array<{ label: string; description?: string; value?: string }>;
    multiSelect?: boolean;
    allowCustomAnswer?: boolean;
  }>;
  [key: string]: unknown;
}

export interface T3ThreadSearchMatch {
  threadId: string;
  projectId?: string;
  title?: string;
  link?: string;
  source?: string;
  snippet?: string;
}

export interface T3ScheduledTask {
  scheduledTaskId: string;
  title?: string;
  enabled: boolean;
  projectId?: string;
  boundThreadId?: string | null;
  freshSession?: boolean;
  sendMode?: "queue" | "auto" | string;
  schedule?: {
    type?: string;
    everyMs?: number;
    timeOfDay?: string;
    weekdays?: number[];
    runAt?: string;
  };
  nextRunAt?: string | null;
  lastRunStatus?: string;
}

export interface T3PullRequestSummary {
  url?: string;
  number?: number;
  repository?: string;
  title?: string;
  state?: string;
  draft?: boolean;
  headRefName?: string;
  baseRefName?: string;
  checksSummary?: string;
  [key: string]: unknown;
}

export interface T3WorktreeRef {
  name: string;
  isRemote?: boolean;
  current?: boolean;
  isDefault?: boolean;
  worktreePath?: string;
}

export interface T3PreparedAttachment {
  id: string;
  uploadUrl?: string;
  relativeUrl?: string;
  type: "image" | "file";
  name: string;
  mimeType: string;
  sizeBytes: number;
}

export type AccessTokenProvider = () => Promise<string>;

/**
 * Extracts the JSON-RPC payload from either an application/json body or an SSE (text/event-stream) body.
 */
export function parseMcpHttpBody<T = unknown>(contentType: string, rawBody: string): JsonRpcResponse<T> {
  if (contentType.includes("text/event-stream")) {
    const lines = rawBody.split(/\r?\n/);
    const dataPayloads: string[] = [];
    let currentData: string[] = [];
    for (const line of lines) {
      if (line.startsWith("data:")) {
        currentData.push(line.slice(5).trimStart());
      } else if (line === "" && currentData.length > 0) {
        dataPayloads.push(currentData.join("\n"));
        currentData = [];
      }
    }
    if (currentData.length > 0) {
      dataPayloads.push(currentData.join("\n"));
    }
    // Find the last JSON-RPC response object (ignoring notifications without `result`/`error`)
    for (let i = dataPayloads.length - 1; i >= 0; i--) {
      const candidate = dataPayloads[i];
      if (!candidate) continue;
      try {
        const parsed = JSON.parse(candidate) as JsonRpcResponse<T>;
        if ("result" in parsed || "error" in parsed) {
          return parsed;
        }
      } catch {
        // Ignore non-JSON SSE comments/pings
      }
    }
    throw new Error(`No JSON-RPC response found in SSE stream: ${rawBody.slice(0, 300)}`);
  }
  return JSON.parse(rawBody) as JsonRpcResponse<T>;
}

/**
 * Extracts structured JSON payload from an MCP tools/call response.
 */
export function extractToolPayload<T = Record<string, unknown>>(result: McpToolCallResult): T {
  if (result.isError) {
    const text = result.content?.map((c) => c.text ?? "").filter(Boolean).join("\n") || "MCP tool returned an error";
    throw new Error(text);
  }
  if (result.structuredContent !== undefined) {
    return result.structuredContent as T;
  }
  const textContent = result.content?.find((c) => c.type === "text" && typeof c.text === "string")?.text;
  if (!textContent) {
    return {} as T;
  }
  try {
    return JSON.parse(textContent) as T;
  } catch {
    return { text: textContent } as unknown as T;
  }
}

export class T3McpClient {
  private sessionId: string | null = null;
  private nextId = 1;
  private initialized = false;
  private serverCapabilities: Record<string, unknown> = {};

  constructor(
    public readonly mcpUrl: string,
    private readonly getAccessToken: AccessTokenProvider,
    private readonly logger: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  getSessionId(): string | null {
    return this.sessionId;
  }

  getServerCapabilities(): Record<string, unknown> {
    return this.serverCapabilities;
  }

  async initialize(): Promise<void> {
    const res = await this.rawRpc<{
      protocolVersion?: string;
      capabilities?: Record<string, unknown>;
      serverInfo?: { name?: string; version?: string };
    }>(
      "initialize",
      {
        protocolVersion: "2025-03-26",
        capabilities: {
          experimental: {
            "io.modelcontextprotocol/events": {},
          },
        },
        clientInfo: {
          name: "t3-discode",
          version: "0.1.0",
        },
      },
      { skipAutoInit: true },
    );
    this.serverCapabilities = res.capabilities ?? {};
    this.initialized = true;

    // Send initialized notification (best-effort)
    try {
      const token = await this.getAccessToken();
      await this.fetchImpl(this.mcpUrl, {
        method: "POST",
        headers: this.buildHeaders(token),
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
    } catch (err) {
      this.logger.debug("notifications/initialized failed (non-fatal)", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    this.logger.info("Connected to T3 Code MCP server", {
      serverName: res.serverInfo?.name,
      serverVersion: res.serverInfo?.version,
    });
  }

  buildHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...extra,
    };
    if (this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId;
    }
    return headers;
  }

  async rawRpc<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { skipAutoInit?: boolean; retryOnSessionExpired?: boolean },
  ): Promise<T> {
    if (!this.initialized && !options?.skipAutoInit) {
      await this.initialize();
    }

    const token = await this.getAccessToken();
    const id = this.nextId++;
    const payload: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const res = await this.fetchImpl(this.mcpUrl, {
      method: "POST",
      headers: this.buildHeaders(token, { "mcp-method": method }),
      body: JSON.stringify(payload),
    });

    const newSessionId = res.headers.get("mcp-session-id");
    if (newSessionId) {
      this.sessionId = newSessionId;
    }

    if (res.status === 404 && this.sessionId && options?.retryOnSessionExpired !== false && !options?.skipAutoInit) {
      // MCP session expired on server restart; re-initialize once
      this.logger.warn("MCP session expired (404), re-initializing");
      this.sessionId = null;
      this.initialized = false;
      await this.initialize();
      return this.rawRpc<T>(method, params, { retryOnSessionExpired: false });
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`MCP HTTP ${res.status} on ${method}: ${errText.slice(0, 300)}`);
    }

    const contentType = res.headers.get("content-type") ?? "application/json";
    const rawBody = await res.text();
    const rpcRes = parseMcpHttpBody<T>(contentType, rawBody);
    if (rpcRes.error) {
      throw new Error(`MCP RPC error (${rpcRes.error.code}) on ${method}: ${rpcRes.error.message}`);
    }
    return rpcRes.result as T;
  }

  async listTools(): Promise<Array<{ name: string; description?: string }>> {
    const res = await this.rawRpc<{ tools: Array<{ name: string; description?: string }> }>("tools/list", {});
    return res.tools ?? [];
  }

  async callTool<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const res = await this.rawRpc<McpToolCallResult>("tools/call", {
      name,
      arguments: args,
    });
    return extractToolPayload<T>(res);
  }

  // --- High-level T3 Code MCP Tool Wrappers ---

  async listEnvironmentLinks(): Promise<T3EnvironmentLinksResult> {
    const res = await this.callTool<{
      environmentId?: string;
      links?: T3EnvironmentLink[];
    }>("t3_environment_links", {});
    return {
      environmentId: res.environmentId,
      links: res.links ?? [],
    };
  }

  async readEnvironment(environmentId?: string): Promise<T3EnvironmentReadResult> {
    return this.callTool<T3EnvironmentReadResult>("t3_environment_read", {
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async listProjects(environmentId?: string): Promise<T3Project[]> {
    const res = await this.callTool<{ projects?: T3Project[]; items?: T3Project[] }>("t3_project_list", {
      ...(environmentId ? { environmentId } : {}),
      limit: 100,
    });
    return res.projects ?? res.items ?? [];
  }

  async readProject(projectId: string, environmentId?: string): Promise<T3Project> {
    const res = await this.callTool<{ project?: T3Project } & T3Project>("t3_project_read", {
      projectId,
      ...(environmentId ? { environmentId } : {}),
    });
    return res.project ?? res;
  }

  async listThreads(options: {
    projectId?: string;
    allProjects?: boolean;
    limit?: number;
    statuses?: string[];
    environmentId?: string;
  } = {}): Promise<T3ThreadSummary[]> {
    const res = await this.callTool<{ threads?: T3ThreadSummary[]; items?: T3ThreadSummary[] }>("t3_thread_list", {
      ...(options.projectId ? { projectId: options.projectId } : { allProjects: options.allProjects ?? true }),
      ...(options.statuses && options.statuses.length > 0 ? { statuses: options.statuses } : {}),
      ...(options.environmentId ? { environmentId: options.environmentId } : {}),
      limit: options.limit ?? 20,
    });
    const list = res.threads ?? res.items ?? [];
    return list.map((t) => ({
      ...t,
      threadId: t.threadId ?? t.id ?? "",
    }));
  }

  async launchThread(params: {
    projectId?: string;
    scratch?: boolean;
    title: string;
    message?: string;
    generateTitle?: boolean;
    providerInstanceId?: string;
    model?: string;
    modelOptions?: Record<string, unknown>;
    runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
    interactionMode?: "default" | "plan";
    worktreeBaseRef?: string;
    environmentId?: string;
  }): Promise<{ threadId: string; link?: string; title?: string; runId?: string }> {
    const args: Record<string, unknown> = {
      title: params.title,
      clientRequestId: crypto.randomUUID(),
      ...(params.projectId ? { projectId: params.projectId } : { scratch: params.scratch ?? true }),
      ...(params.message ? { message: params.message } : {}),
      ...(params.generateTitle !== undefined ? { generateTitle: params.generateTitle } : {}),
      ...(params.runtimeMode ? { runtimeMode: params.runtimeMode } : {}),
      ...(params.interactionMode ? { interactionMode: params.interactionMode } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    };
    if (params.providerInstanceId && params.model) {
      args.modelSelection = {
        instanceId: params.providerInstanceId,
        model: params.model,
        ...(params.modelOptions && Object.keys(params.modelOptions).length > 0
          ? { options: params.modelOptions }
          : {}),
      };
    }
    if (params.worktreeBaseRef) {
      args.workspaceStrategy = {
        type: "worktree",
        baseRef: params.worktreeBaseRef,
      };
    }
    const res = await this.callTool<{
      threadId?: string;
      id?: string;
      thread?: { threadId?: string; id?: string; title?: string; link?: string };
      link?: string;
      title?: string;
      runId?: string;
    }>("t3_thread_launch", args);
    const threadId = res.threadId ?? res.id ?? res.thread?.threadId ?? res.thread?.id;
    if (!threadId) {
      throw new Error("t3_thread_launch did not return a threadId");
    }
    return {
      threadId,
      link: res.link ?? res.thread?.link,
      title: res.title ?? res.thread?.title ?? params.title,
      runId: res.runId,
    };
  }

  async readThread(params: {
    threadId: string;
    view?: "messages" | "activity";
    afterPosition?: number;
    limit?: number;
    maxCharsPerItem?: number;
    itemId?: string;
    textOffset?: number;
    environmentId?: string;
  }): Promise<T3ThreadReadResult> {
    return this.callTool<T3ThreadReadResult>("t3_thread_read", {
      threadId: params.threadId,
      view: params.view ?? "messages",
      ...(params.afterPosition !== undefined ? { afterPosition: params.afterPosition } : {}),
      ...(params.itemId ? { itemId: params.itemId } : {}),
      ...(params.textOffset !== undefined ? { textOffset: params.textOffset } : {}),
      maxCharsPerItem: params.maxCharsPerItem ?? 20_000,
      limit: params.limit ?? 30,
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  /**
   * Reads all pages after `afterPosition`, following `hasMore` / `nextPosition`
   * when T3 Code truncates a page due to its response byte budget or item limit.
   */
  async readThreadAllAfter(params: {
    threadId: string;
    view?: "messages" | "activity";
    afterPosition: number;
    limit?: number;
    maxCharsPerItem?: number;
    environmentId?: string;
    maxPages?: number;
  }): Promise<T3ThreadReadResult> {
    const maxPages = params.maxPages ?? 15;
    let cursor = params.afterPosition;
    let latestPage: T3ThreadReadResult | undefined;
    const mergedItems: T3ThreadMessageItem[] = [];
    const seenKeys = new Set<string>();

    for (let page = 0; page < maxPages; page++) {
      const res = await this.readThread({
        threadId: params.threadId,
        view: params.view,
        afterPosition: cursor,
        limit: params.limit ?? 50,
        maxCharsPerItem: params.maxCharsPerItem,
        environmentId: params.environmentId,
      });
      latestPage = res;
      const pageItems = res.items ?? res.messages ?? [];
      for (const item of pageItems) {
        const dedupeKey =
          typeof item.position === "number"
            ? `pos:${item.position}`
            : item.itemId ?? item.id ?? `idx:${mergedItems.length}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);
        mergedItems.push(item);
      }

      const nextPos =
        typeof res.nextPosition === "number"
          ? res.nextPosition
          : pageItems.reduce(
              (acc, item) => (typeof item.position === "number" ? Math.max(acc, item.position) : acc),
              cursor,
            );
      if (!res.hasMore || nextPos <= cursor) {
        break;
      }
      cursor = nextPos;
    }

    return {
      ...(latestPage ?? {}),
      items: mergedItems,
    };
  }

  /**
   * Fetches any remaining text chunks for an item when `textTruncated` is true.
   */
  async readFullItemText(
    threadId: string,
    item: T3ThreadMessageItem,
    environmentId?: string,
    options?: { view?: "messages" | "activity"; maxChunks?: number },
  ): Promise<string> {
    let text =
      typeof item.text === "string"
        ? item.text
        : typeof item.content === "string"
          ? item.content
          : "";
    const itemId = item.itemId ?? item.id;
    let truncated = Boolean(item.textTruncated);
    let nextOffset = typeof item.nextTextOffset === "number" ? item.nextTextOffset : text.length;
    const maxChunks = options?.maxChunks ?? 10;
    let guard = 0;

    while (truncated && itemId && guard < maxChunks) {
      guard++;
      const cont = await this.readThread({
        threadId,
        view: options?.view,
        itemId,
        textOffset: nextOffset,
        maxCharsPerItem: 20_000,
        environmentId,
      });
      const contItem =
        (cont.items ?? cont.messages ?? []).find((i) => (i.itemId ?? i.id) === itemId) ??
        (cont.items ?? cont.messages ?? [])[0];
      const extra =
        typeof contItem?.text === "string"
          ? contItem.text
          : typeof contItem?.content === "string"
            ? contItem.content
            : "";
      if (!extra) break;
      text += extra;
      truncated = Boolean(contItem?.textTruncated);
      nextOffset =
        typeof contItem?.nextTextOffset === "number"
          ? contItem.nextTextOffset
          : text.length;
    }
    return text;
  }

  async sendMessage(params: {
    threadId: string;
    message: string;
    mode?: "auto" | "queue" | "steer" | "restart";
    freshContext?: boolean;
    environmentId?: string;
  }): Promise<{ runId?: string; status?: string; delivery?: string; link?: string }> {
    return this.callTool("t3_thread_send", {
      threadId: params.threadId,
      message: params.message,
      mode: params.mode ?? "auto",
      ...(params.freshContext ? { freshContext: true } : {}),
      clientRequestId: crypto.randomUUID(),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async interruptThread(threadId: string, reason?: string, environmentId?: string): Promise<Record<string, unknown>> {
    return this.callTool("t3_thread_interrupt", {
      threadId,
      ...(reason ? { reason } : {}),
      clientRequestId: crypto.randomUUID(),
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async forceStopThread(
    threadId: string,
    runId: string,
    environmentId?: string,
  ): Promise<Record<string, unknown>> {
    return this.callTool("t3_thread_force_stop", {
      threadId,
      runId,
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async searchThreads(params: {
    query: string;
    projectId?: string;
    limit?: number;
    environmentId?: string;
  }): Promise<T3ThreadSearchMatch[]> {
    const res = await this.callTool<{ matches?: T3ThreadSearchMatch[] }>("t3_thread_search", {
      query: params.query,
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(params.limit ? { limit: params.limit } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
    return res.matches ?? [];
  }

  async forkThread(params: {
    threadId: string;
    title?: string;
    runId?: string;
    environmentId?: string;
  }): Promise<{ threadId?: string; link?: string; title?: string; [key: string]: unknown }> {
    const res = await this.callTool<{
      threadId?: string;
      targetThreadId?: string;
      forkedThreadId?: string;
      thread?: { threadId?: string; id?: string; title?: string; link?: string };
      link?: string;
      title?: string;
      [key: string]: unknown;
    }>("t3_thread_transfer", {
      action: "fork",
      threadId: params.threadId,
      sourcePoint: params.runId
        ? { type: "run", runId: params.runId }
        : { type: "latest_stable" },
      ...(params.title ? { title: params.title } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
    return {
      ...res,
      threadId:
        res.threadId ??
        res.forkedThreadId ??
        res.targetThreadId ??
        res.thread?.threadId ??
        res.thread?.id,
      link: res.link ?? res.thread?.link,
      title: res.title ?? res.thread?.title ?? params.title,
    };
  }

  async prepareAttachmentUpload(upload: {
    type: "image" | "file";
    name: string;
    mimeType: string;
    sizeBytes: number;
  }): Promise<T3PreparedAttachment> {
    const res = await this.callTool<{
      id?: string;
      attachmentId?: string;
      uploadUrl?: string;
      relativeUrl?: string;
      upload?: { id?: string; uploadUrl?: string; relativeUrl?: string };
    }>("t3_attachment_prepare_upload", { upload });
    const id = res.id ?? res.attachmentId ?? res.upload?.id;
    const uploadUrl = res.uploadUrl ?? res.upload?.uploadUrl;
    const relativeUrl = res.relativeUrl ?? res.upload?.relativeUrl;
    if (!id || (!uploadUrl && !relativeUrl)) {
      throw new Error("t3_attachment_prepare_upload did not return an attachment id and upload URL");
    }
    return {
      id,
      uploadUrl,
      relativeUrl,
      ...upload,
    };
  }

  async uploadAttachmentBytes(prepared: T3PreparedAttachment, bytes: Uint8Array): Promise<void> {
    const targetUrl = prepared.uploadUrl
      ? prepared.uploadUrl
      : new URL(prepared.relativeUrl!, new URL(this.mcpUrl).origin).toString();
    const token = await this.getAccessToken();
    const headers: Record<string, string> = {
      "Content-Type": prepared.mimeType || "application/octet-stream",
    };
    if (!prepared.uploadUrl || targetUrl.startsWith(new URL(this.mcpUrl).origin)) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await this.fetchImpl(targetUrl, {
      method: "POST",
      headers,
      body: bytes.slice(),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Attachment upload HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
  }

  async discardAttachment(id: string): Promise<void> {
    await this.callTool("t3_attachment_discard", { id }).catch(() => undefined);
  }

  async sendAttachments(params: {
    threadId: string;
    message?: string;
    attachments: Array<{
      type: "image" | "file";
      id: string;
      name: string;
      mimeType: string;
      sizeBytes: number;
    }>;
  }): Promise<Record<string, unknown>> {
    return this.callTool("t3_thread_send_attachments", {
      threadId: params.threadId,
      clientRequestId: crypto.randomUUID(),
      ...(params.message ? { message: params.message } : {}),
      attachments: params.attachments,
    });
  }

  async listScheduledTasks(params: {
    projectId?: string;
    scheduledTaskId?: string;
    environmentId?: string;
  } = {}): Promise<T3ScheduledTask[]> {
    const res = await this.callTool<{ tasks?: T3ScheduledTask[] }>("list_scheduled_tasks", {
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(params.scheduledTaskId ? { scheduledTaskId: params.scheduledTaskId } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
    return res.tasks ?? [];
  }

  async toggleScheduledTask(params: {
    scheduledTaskId: string;
    enabled: boolean;
    environmentId?: string;
  }): Promise<Record<string, unknown>> {
    return this.callTool("schedule_task", {
      scheduledTaskId: params.scheduledTaskId,
      enabled: params.enabled,
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async deleteScheduledTask(
    scheduledTaskId: string,
    environmentId?: string,
  ): Promise<Record<string, unknown>> {
    return this.callTool("delete_scheduled_task", {
      scheduledTaskId,
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async runScheduledTaskNow(
    taskId: string,
    environmentId?: string,
  ): Promise<{
    threadId?: string;
    link?: string;
    thread?: { threadId?: string; id?: string; link?: string; title?: string };
    [key: string]: unknown;
  }> {
    return this.callTool("run_scheduled_task_now", {
      taskId,
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async listThreadPullRequests(params: {
    threadId: string;
    states?: Array<"open" | "closed" | "merged">;
    environmentId?: string;
  }): Promise<T3PullRequestSummary[]> {
    const res = await this.callTool<{ pullRequests?: T3PullRequestSummary[] }>(
      "list_thread_pull_requests",
      {
        threadId: params.threadId,
        ...(params.states ? { states: params.states } : {}),
        ...(params.environmentId ? { environmentId: params.environmentId } : {}),
      },
    );
    return res.pullRequests ?? [];
  }

  async readPullRequest(params: {
    number?: number;
    repository?: string;
    include?: Array<"body" | "checks" | "threads" | "comments" | "diff" | "artifacts">;
    environmentId?: string;
  }): Promise<Record<string, unknown>> {
    return this.callTool("pull_request_read", {
      ...(params.number !== undefined ? { number: params.number } : {}),
      ...(params.repository ? { repository: params.repository } : {}),
      ...(params.include ? { include: params.include } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async mergePullRequest(params: {
    number: number;
    repository: string;
    expectedHeadSha: string;
    method?: string;
    environmentId?: string;
  }): Promise<Record<string, unknown>> {
    return this.callTool("pull_request_merge", {
      number: params.number,
      repository: params.repository,
      expectedHeadSha: params.expectedHeadSha,
      ...(params.method ? { method: params.method } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async getCiLogs(params: {
    number?: number;
    repository?: string;
    check?: string;
    tailLines?: number;
    environmentId?: string;
  }): Promise<Record<string, unknown>> {
    return this.callTool("ci_logs", {
      ...(params.number !== undefined ? { number: params.number } : {}),
      ...(params.repository ? { repository: params.repository } : {}),
      ...(params.check ? { check: params.check } : {}),
      ...(params.tailLines ? { tailLines: params.tailLines } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async rerunCi(params: {
    number?: number;
    repository?: string;
    check?: string;
    environmentId?: string;
  }): Promise<Record<string, unknown>> {
    return this.callTool("ci_rerun", {
      ...(params.number !== undefined ? { number: params.number } : {}),
      ...(params.repository ? { repository: params.repository } : {}),
      ...(params.check ? { check: params.check } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async listWorktrees(params: {
    threadId: string;
    query?: string;
    limit?: number;
    environmentId?: string;
  }): Promise<T3WorktreeRef[]> {
    const res = await this.callTool<{ refs?: T3WorktreeRef[] }>("t3_worktree_list", {
      threadId: params.threadId,
      ...(params.query ? { query: params.query } : {}),
      ...(params.limit ? { limit: params.limit } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
    return res.refs ?? [];
  }

  async createProject(params: {
    title: string;
    workspaceRoot?: string;
    createWorkspaceRootIfMissing?: boolean;
    environmentId?: string;
  }): Promise<{ project?: T3Project; id?: string; title?: string; workspaceRoot?: string; [key: string]: unknown }> {
    return this.callTool("t3_project_create", {
      title: params.title,
      ...(params.workspaceRoot ? { workspaceRoot: params.workspaceRoot } : {}),
      ...(params.createWorkspaceRootIfMissing !== undefined
        ? { createWorkspaceRootIfMissing: params.createWorkspaceRootIfMissing }
        : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async cloneProject(params: {
    remoteUrl?: string;
    repository?: string;
    destinationPath: string;
    protocol?: "auto" | "ssh" | "https";
    environmentId?: string;
  }): Promise<Record<string, unknown>> {
    return this.callTool("t3_project_clone", {
      destinationPath: params.destinationPath,
      ...(params.remoteUrl ? { remoteUrl: params.remoteUrl } : {}),
      ...(params.repository ? { repository: params.repository } : {}),
      ...(params.protocol ? { protocol: params.protocol } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async readMcpServers(params: {
    projectId?: string;
    environmentId?: string;
  } = {}): Promise<{
    servers: Record<string, Record<string, unknown>>;
    [key: string]: unknown;
  }> {
    const res = await this.callTool<{
      servers?: Record<string, Record<string, unknown>>;
      [key: string]: unknown;
    }>("t3_mcp_servers_read", {
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
    return {
      ...res,
      servers: res.servers ?? {},
    };
  }

  async configureThread(params: {
    threadId: string;
    providerInstanceId?: string;
    model?: string;
    modelOptions?: Record<string, unknown>;
    environmentId?: string;
  }): Promise<Record<string, unknown>> {
    return this.callTool("t3_thread_configure", {
      threadId: params.threadId,
      ...(params.providerInstanceId && params.model
        ? {
            modelSelection: {
              instanceId: params.providerInstanceId,
              model: params.model,
              ...(params.modelOptions && Object.keys(params.modelOptions).length > 0
                ? { options: params.modelOptions }
                : {}),
            },
          }
        : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async getCapabilities(
    environmentIdOrOptions?:
      | string
      | { environmentId?: string; refresh?: boolean; search?: string },
  ): Promise<T3CapabilitiesResult> {
    const opts =
      typeof environmentIdOrOptions === "string"
        ? { environmentId: environmentIdOrOptions }
        : (environmentIdOrOptions ?? {});
    return this.callTool<T3CapabilitiesResult>("orchestrator_capabilities", {
      ...(opts.environmentId ? { environmentId: opts.environmentId } : {}),
      ...(opts.refresh ? { refresh: true } : {}),
      ...(opts.search ? { search: opts.search } : {}),
    });
  }

  async readPendingRequest(
    threadId: string,
    requestId: string,
    environmentId?: string,
  ): Promise<T3PendingRequest> {
    return this.callTool<T3PendingRequest>("t3_pending_request", {
      action: "read",
      threadId,
      requestId,
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async listPendingRequests(threadId: string, environmentId?: string): Promise<T3PendingRequest[]> {
    const res = await this.callTool<{
      requestIds?: string[];
      requests?: T3PendingRequest[];
      items?: T3PendingRequest[];
    }>("t3_pending_request", {
      action: "list",
      threadId,
      ...(environmentId ? { environmentId } : {}),
    });
    if (Array.isArray(res.requests) && res.requests.length > 0) return res.requests;
    if (Array.isArray(res.items) && res.items.length > 0) return res.items;
    const ids = res.requestIds ?? [];
    if (ids.length === 0) return [];
    const detailed = await Promise.all(
      ids.map((requestId) =>
        this.readPendingRequest(threadId, requestId, environmentId).catch(
          (): T3PendingRequest => ({ requestId }),
        ),
      ),
    );
    return detailed;
  }

  async respondPendingRequest(
    threadId: string,
    requestId: string,
    answers: Record<string, unknown>,
    environmentId?: string,
  ): Promise<Record<string, unknown>> {
    return this.callTool("t3_pending_request", {
      action: "respond",
      threadId,
      requestId,
      answers,
      ...(environmentId ? { environmentId } : {}),
    });
  }

  async organizeThread(params: {
    threadId: string;
    action:
      | "pin"
      | "unpin"
      | "snooze"
      | "unsnooze"
      | "settle"
      | "unsettle"
      | "archive"
      | "unarchive"
      | "mark_unread";
    environmentId?: string;
  }): Promise<Record<string, unknown>> {
    return this.callTool("t3_thread_organize", {
      threadId: params.threadId,
      action: params.action,
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async updateThread(params: {
    threadId: string;
    action: "rename" | "regenerate_title";
    title?: string;
    environmentId?: string;
  }): Promise<{
    title?: string;
    thread?: { threadId?: string; id?: string; title?: string };
    [key: string]: unknown;
  }> {
    return this.callTool("t3_thread_update", {
      threadId: params.threadId,
      action: params.action,
      ...(params.title !== undefined ? { title: params.title } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }

  async manageQueue(params: {
    threadId: string;
    action: "list" | "read" | "cancel" | "promote_to_steer";
    queuedRunId?: string;
    environmentId?: string;
  }): Promise<{
    items?: Array<{
      queuedRunId?: string;
      runId?: string;
      id?: string;
      text?: string;
      message?: string;
      prompt?: string;
      preview?: string;
      createdAt?: string;
    }>;
    runs?: Array<{
      queuedRunId?: string;
      runId?: string;
      id?: string;
      text?: string;
      message?: string;
      prompt?: string;
      preview?: string;
      createdAt?: string;
    }>;
    queuedRuns?: Array<{
      queuedRunId?: string;
      runId?: string;
      id?: string;
      text?: string;
      message?: string;
      prompt?: string;
      preview?: string;
      createdAt?: string;
    }>;
    [key: string]: unknown;
  }> {
    return this.callTool("t3_queue", {
      action: params.action,
      threadId: params.threadId,
      ...(params.queuedRunId ? { queuedRunId: params.queuedRunId } : {}),
      ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    });
  }
}
