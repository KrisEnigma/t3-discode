import fs from "node:fs/promises";
import path from "node:path";
import type { EventCursorStore } from "../mcp/events.js";

export type ThreadStatusKind =
  | "working"
  | "delegating"
  | "waiting"
  | "idle"
  | "failed"
  | "stopped";

export interface ThreadBinding {
  discordThreadId: string;
  discordChannelId: string;
  t3ThreadId: string;
  t3ProjectId?: string;
  t3ProjectTitle?: string;
  t3ThreadLink?: string;
  environmentId?: string;
  environmentLabel?: string;
  baseTitle?: string;
  currentModel?: string;
  currentEffort?: string;
  currentStatus?: ThreadStatusKind;
  statusMessageId?: string;
  inboxMessageId?: string;
  lastReadPosition: number;
  createdByUserId: string;
  /**
   * When true, bot messages in this thread are mirrored as usual but sent with
   * SuppressNotifications and without pings. Auto-discovered T3 Code threads
   * start silent and become engaged once the user writes from Discord.
   */
  silent?: boolean;
  /** The T3 Code settle this Discord thread was last closed for, so each one closes it only once. */
  closedForSettle?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelProjectBinding {
  discordChannelId: string;
  t3ProjectId?: string;
  t3ProjectTitle?: string;
  environmentId?: string;
  environmentLabel?: string;
  updatedAt: string;
}

export interface CategoryEnvironmentBinding {
  discordCategoryId: string;
  environmentId?: string;
  environmentLabel: string;
  updatedAt: string;
}

export interface UserModelPreference {
  providerInstanceId: string;
  model: string;
  effort?: string;
  interactionMode?: "default" | "plan";
  updatedAt: string;
}

export interface OpsChannelsConfig {
  dashboardChannelId?: string;
  dashboardMessageId?: string;
  inboxChannelId?: string;
  updatedAt: string;
}

export interface ScheduledResume {
  discordThreadId: string;
  t3ThreadId: string;
  environmentId?: string;
  runAt: string;
  prompt: string;
  requestedByUserId: string;
  reason?: string;
  createdAt: string;
}

export interface PersistedSubagentInspectRef {
  childThreadId: string;
  environmentId?: string;
  environmentLabel?: string;
  parentDiscordChannelId: string;
  parentDiscordThreadId: string;
  taskDescription?: string;
}

export interface PersistedPendingQuestionDraft {
  id: string;
  userId: string;
  discordThreadId: string;
  t3ThreadId: string;
  environmentId?: string;
  requestId: string;
  questionId: string;
  options: Array<{ label: string; value: string }>;
  createdAt: number;
}

export interface PersistedState {
  version: 1;
  threads: Record<string, ThreadBinding>; // keyed by discordThreadId
  channelProjects: Record<string, ChannelProjectBinding>; // keyed by discordChannelId
  categoryEnvironments: Record<string, CategoryEnvironmentBinding>; // keyed by discordCategoryId
  eventCursors: Record<string, string>;
  userPreferences: Record<string, UserModelPreference>; // keyed by discordUserId
  opsChannels?: OpsChannelsConfig;
  scheduledResumes?: Record<string, ScheduledResume>; // keyed by discordThreadId
  subagentInspectRefs?: Record<string, PersistedSubagentInspectRef>;
  pendingQuestionDrafts?: Record<string, PersistedPendingQuestionDraft>;
  /** Newest Discord message the bot took in; later ones were sent while it was offline. */
  lastDiscordMessageId?: string;
}

const EMPTY_STATE: PersistedState = {
  version: 1,
  threads: {},
  channelProjects: {},
  categoryEnvironments: {},
  eventCursors: {},
  userPreferences: {},
  scheduledResumes: {},
  subagentInspectRefs: {},
  pendingQuestionDrafts: {},
};

export class StateStore implements EventCursorStore {
  private state: PersistedState = structuredClone(EMPTY_STATE);
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      this.state = {
        version: 1,
        threads: parsed.threads ?? {},
        channelProjects: parsed.channelProjects ?? {},
        categoryEnvironments: parsed.categoryEnvironments ?? {},
        eventCursors: parsed.eventCursors ?? {},
        userPreferences: parsed.userPreferences ?? {},
        ...(parsed.opsChannels ? { opsChannels: parsed.opsChannels } : {}),
        scheduledResumes: parsed.scheduledResumes ?? {},
        subagentInspectRefs: parsed.subagentInspectRefs ?? {},
        pendingQuestionDrafts: parsed.pendingQuestionDrafts ?? {},
        ...(parsed.lastDiscordMessageId
          ? { lastDiscordMessageId: parsed.lastDiscordMessageId }
          : {}),
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.state = structuredClone(EMPTY_STATE);
        return;
      }
      throw err;
    }
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.state, null, 2);
    this.writeChain = this.writeChain.then(async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const tmp = `${this.filePath}.tmp.${process.pid}`;
      await fs.writeFile(tmp, snapshot, { mode: 0o600 });
      await fs.rename(tmp, this.filePath);
    });
    return this.writeChain;
  }

  getLastDiscordMessageId(): string | undefined {
    return this.state.lastDiscordMessageId;
  }

  /** Only moves forward, since messages from different channels can arrive out of order. */
  async advanceLastDiscordMessageId(id: string): Promise<void> {
    if (BigInt(id) <= BigInt(this.state.lastDiscordMessageId ?? 0)) return;
    this.state.lastDiscordMessageId = id;
    await this.persist();
  }

  getThreadByDiscordId(discordThreadId: string): ThreadBinding | undefined {
    return this.state.threads[discordThreadId];
  }

  getThreadByT3Id(t3ThreadId: string): ThreadBinding | undefined {
    return Object.values(this.state.threads).find((t) => t.t3ThreadId === t3ThreadId);
  }

  listThreadBindings(): ThreadBinding[] {
    return Object.values(this.state.threads);
  }

  async bindThread(binding: Omit<ThreadBinding, "createdAt" | "updatedAt">): Promise<ThreadBinding> {
    const existing = this.state.threads[binding.discordThreadId];
    const now = new Date().toISOString();
    const record: ThreadBinding = {
      ...binding,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.state.threads[binding.discordThreadId] = record;
    await this.persist();
    return record;
  }

  async updateLastReadPosition(discordThreadId: string, position: number): Promise<void> {
    const existing = this.state.threads[discordThreadId];
    if (!existing) return;
    if (position <= existing.lastReadPosition) return;
    existing.lastReadPosition = position;
    existing.updatedAt = new Date().toISOString();
    await this.persist();
  }

  async updateThreadDisplayMeta(
    discordThreadId: string,
    patch: {
      baseTitle?: string;
      currentModel?: string;
      currentEffort?: string;
      currentStatus?: ThreadStatusKind;
    },
  ): Promise<boolean> {
    const existing = this.state.threads[discordThreadId];
    if (!existing) return false;
    let changed = false;
    if (patch.baseTitle !== undefined && patch.baseTitle !== existing.baseTitle) {
      existing.baseTitle = patch.baseTitle;
      changed = true;
    }
    if (patch.currentModel !== undefined && patch.currentModel !== existing.currentModel) {
      existing.currentModel = patch.currentModel;
      changed = true;
    }
    if (patch.currentEffort !== undefined && patch.currentEffort !== existing.currentEffort) {
      existing.currentEffort = patch.currentEffort;
      changed = true;
    }
    if (patch.currentStatus !== undefined && patch.currentStatus !== existing.currentStatus) {
      existing.currentStatus = patch.currentStatus;
      changed = true;
    }
    if (changed) {
      existing.updatedAt = new Date().toISOString();
      await this.persist();
    }
    return changed;
  }

  async setThreadSilent(discordThreadId: string, silent: boolean): Promise<void> {
    const existing = this.state.threads[discordThreadId];
    if (!existing) return;
    if (existing.silent === silent) return;
    existing.silent = silent;
    existing.updatedAt = new Date().toISOString();
    await this.persist();
  }

  async setClosedForSettle(discordThreadId: string, settle: string): Promise<void> {
    const existing = this.state.threads[discordThreadId];
    if (!existing) return;
    existing.closedForSettle = settle;
    existing.updatedAt = new Date().toISOString();
    await this.persist();
  }

  async setStatusMessageId(
    discordThreadId: string,
    statusMessageId: string | undefined,
  ): Promise<void> {
    const existing = this.state.threads[discordThreadId];
    if (!existing) return;
    if (existing.statusMessageId === statusMessageId) return;
    if (statusMessageId) {
      existing.statusMessageId = statusMessageId;
    } else {
      delete existing.statusMessageId;
    }
    existing.updatedAt = new Date().toISOString();
    await this.persist();
  }

  async setInboxMessageId(
    discordThreadId: string,
    inboxMessageId: string | undefined,
  ): Promise<void> {
    const existing = this.state.threads[discordThreadId];
    if (!existing) return;
    if (existing.inboxMessageId === inboxMessageId) return;
    if (inboxMessageId) {
      existing.inboxMessageId = inboxMessageId;
    } else {
      delete existing.inboxMessageId;
    }
    existing.updatedAt = new Date().toISOString();
    await this.persist();
  }

  async unbindThread(discordThreadId: string): Promise<void> {
    let changed = false;
    if (this.state.threads[discordThreadId]) {
      delete this.state.threads[discordThreadId];
      changed = true;
    }
    if (this.state.scheduledResumes?.[discordThreadId]) {
      delete this.state.scheduledResumes[discordThreadId];
      changed = true;
    }
    if (!changed) return;
    await this.persist();
  }

  getScheduledResume(discordThreadId: string): ScheduledResume | undefined {
    return this.state.scheduledResumes?.[discordThreadId];
  }

  listScheduledResumes(): ScheduledResume[] {
    return Object.values(this.state.scheduledResumes ?? {});
  }

  async setScheduledResume(
    resume: Omit<ScheduledResume, "createdAt">,
  ): Promise<ScheduledResume> {
    const record: ScheduledResume = {
      ...resume,
      createdAt: new Date().toISOString(),
    };
    this.state.scheduledResumes ??= {};
    this.state.scheduledResumes[resume.discordThreadId] = record;
    await this.persist();
    return record;
  }

  async deleteScheduledResume(discordThreadId: string): Promise<boolean> {
    if (!this.state.scheduledResumes?.[discordThreadId]) return false;
    delete this.state.scheduledResumes[discordThreadId];
    await this.persist();
    return true;
  }

  listSubagentInspectRefs(): Array<[string, PersistedSubagentInspectRef]> {
    return Object.entries(this.state.subagentInspectRefs ?? {});
  }

  async setSubagentInspectRef(
    hash: string,
    entry: PersistedSubagentInspectRef,
    maxEntries = 300,
  ): Promise<void> {
    this.state.subagentInspectRefs ??= {};
    this.state.subagentInspectRefs[hash] = entry;
    const keys = Object.keys(this.state.subagentInspectRefs);
    if (keys.length > maxEntries) {
      for (const old of keys.slice(0, keys.length - maxEntries)) {
        delete this.state.subagentInspectRefs[old];
      }
    }
    await this.persist();
  }

  listPendingQuestionDrafts(): PersistedPendingQuestionDraft[] {
    return Object.values(this.state.pendingQuestionDrafts ?? {});
  }

  async setPendingQuestionDraft(
    draft: PersistedPendingQuestionDraft,
    maxEntries = 200,
  ): Promise<void> {
    this.state.pendingQuestionDrafts ??= {};
    this.state.pendingQuestionDrafts[draft.id] = draft;
    const keys = Object.keys(this.state.pendingQuestionDrafts);
    if (keys.length > maxEntries) {
      for (const old of keys.slice(0, keys.length - maxEntries)) {
        delete this.state.pendingQuestionDrafts[old];
      }
    }
    await this.persist();
  }

  async deletePendingQuestionDraft(draftId: string): Promise<void> {
    if (!this.state.pendingQuestionDrafts?.[draftId]) return;
    delete this.state.pendingQuestionDrafts[draftId];
    await this.persist();
  }

  getChannelProject(discordChannelId: string): ChannelProjectBinding | undefined {
    return this.state.channelProjects[discordChannelId];
  }

  listChannelProjects(): ChannelProjectBinding[] {
    return Object.values(this.state.channelProjects);
  }

  async setChannelProject(
    discordChannelId: string,
    t3ProjectId?: string,
    t3ProjectTitle?: string,
    environmentId?: string,
    environmentLabel?: string,
  ): Promise<ChannelProjectBinding> {
    const record: ChannelProjectBinding = {
      discordChannelId,
      ...(t3ProjectId ? { t3ProjectId } : {}),
      ...(t3ProjectTitle ? { t3ProjectTitle } : {}),
      ...(environmentId ? { environmentId } : {}),
      ...(environmentLabel ? { environmentLabel } : {}),
      updatedAt: new Date().toISOString(),
    };
    this.state.channelProjects[discordChannelId] = record;
    await this.persist();
    return record;
  }

  getCategoryEnvironment(discordCategoryId: string): CategoryEnvironmentBinding | undefined {
    return this.state.categoryEnvironments[discordCategoryId];
  }

  listCategoryEnvironments(): CategoryEnvironmentBinding[] {
    return Object.values(this.state.categoryEnvironments);
  }

  getOpsChannels(): OpsChannelsConfig | undefined {
    return this.state.opsChannels;
  }

  async setOpsChannels(
    patch: Partial<Omit<OpsChannelsConfig, "updatedAt">>,
  ): Promise<OpsChannelsConfig> {
    const record: OpsChannelsConfig = {
      ...(this.state.opsChannels ?? {}),
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.state.opsChannels = record;
    await this.persist();
    return record;
  }

  async setCategoryEnvironment(
    discordCategoryId: string,
    environmentId: string | undefined,
    environmentLabel: string,
  ): Promise<CategoryEnvironmentBinding> {
    const record: CategoryEnvironmentBinding = {
      discordCategoryId,
      ...(environmentId ? { environmentId } : {}),
      environmentLabel,
      updatedAt: new Date().toISOString(),
    };
    this.state.categoryEnvironments[discordCategoryId] = record;
    await this.persist();
    return record;
  }

  getCursor(eventType: string): string | undefined {
    return this.state.eventCursors[eventType];
  }

  async setCursor(eventType: string, cursor: string): Promise<void> {
    if (this.state.eventCursors[eventType] === cursor) return;
    this.state.eventCursors[eventType] = cursor;
    await this.persist();
  }

  getUserPreference(discordUserId: string): UserModelPreference | undefined {
    return this.state.userPreferences[discordUserId];
  }

  async setUserPreference(
    discordUserId: string,
    pref: Omit<UserModelPreference, "updatedAt">,
  ): Promise<UserModelPreference> {
    const record: UserModelPreference = {
      ...pref,
      updatedAt: new Date().toISOString(),
    };
    this.state.userPreferences[discordUserId] = record;
    await this.persist();
    return record;
  }
}
