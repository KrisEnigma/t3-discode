import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import type { T3Project, T3ProviderCapability } from "../mcp/client.js";
import type { UserModelPreference } from "../state/store.js";

export const EFFORT_OPTION_KEYS = [
  "effort",
  "thought_level",
  "reasoningEffort",
  "reasoning_effort",
  "variant",
] as const;

export const PICKER_CUSTOM_ID_PREFIX = {
  provider: "t3_new_prov:",
  model: "t3_new_model:",
  effort: "t3_new_effort:",
  option: "t3_new_opt:",
  mode: "t3_new_mode:",
  refresh: "t3_new_ref:",
  modal: "t3_new_modal:",
  launch: "t3_new_launch:",
  cancel: "t3_new_cancel:",
  submit: "t3_new_submit:",
  // Interactive /models switcher inside an existing thread
  switchProvider: "t3_sw_prov:",
  switchModel: "t3_sw_model:",
  switchEffort: "t3_sw_effort:",
  switchOption: "t3_sw_opt:",
  switchRefresh: "t3_sw_ref:",
  switchApply: "t3_sw_apply:",
  switchCancel: "t3_sw_cancel:",
  // 1-tap Stop button on live status messages
  stopTurn: "t3_stop_turn:",
  // 1-tap Inspect subagent button on live status messages
  inspectSubagent: "t3_sub_open:",
  // Clickable answer buttons for agent questions
  questionAnswer: "t3_q_ans:",
  // Ephemeral /secret modal
  secretSubmit: "t3_secret_submit:",
  // Card for an agent's own secret request
  secretEnter: "t3_secret_ent:",
  secretDecline: "t3_secret_dec:",
  secretAnswer: "t3_secret_ans:",
  // Queue management buttons
  queueSteer: "t3_q_steer:",
  queueCancel: "t3_q_cancel:",
  prMerge: "t3_pr_merge:",
  prMergeCancel: "t3_pr_mcancel:",
  update: "t3_update:",
  // Mobile-friendly thread action buttons
  threadDone: "t3_th_done:",
  threadModels: "t3_th_models:",
  threadQueue: "t3_th_queue:",
  threadQueueSubmit: "t3_th_qsub:",
  threadResume: "t3_th_res:",
  threadResumeCancel: "t3_th_rcan:",
  threadResumeSubmit: "t3_th_rsub:",
  // Live OPS dashboard refresh button
  dashboardRefresh: "t3_dash_ref",
  // Scheduled task quick action buttons
  scheduleRun: "t3_sch_run:",
  scheduleToggle: "t3_sch_tog:",
} as const;

export interface ModelExtraOptionSpec {
  id: string;
  values: Array<string | boolean>;
  defaultValue?: string | boolean;
}

export interface ModelCatalogEntry {
  providerInstanceId: string;
  providerName: string;
  modelId: string;
  label: string;
  favorite: boolean;
  effortOptionId?: string;
  effortValues: string[];
  effortDefault?: string;
  extraOptions: ModelExtraOptionSpec[];
}

export interface NewThreadDraft {
  id: string;
  userId: string;
  channelId: string;
  sourceMessageId?: string;
  existingDiscordThreadId?: string;
  environmentId?: string;
  environmentLabel?: string;
  projectId?: string;
  projectTitle: string;
  prompt?: string;
  title?: string;
  worktree?: string;
  providerFilter?: string;
  providerInstanceId?: string;
  model?: string;
  effort?: string;
  extraOptions?: Record<string, string | boolean>;
  interactionMode: "default" | "plan";
  createdAt: number;
  /** Snapshot used to re-render the picker without waiting on MCP. */
  catalog?: ModelCatalogEntry[];
}

export function encodeModelKey(providerInstanceId: string, modelId: string): string {
  return `${providerInstanceId}::${modelId}`;
}

export function decodeModelKey(raw: string): {
  providerInstanceId?: string;
  modelId: string;
} {
  const sepIdx = raw.indexOf("::");
  if (sepIdx === -1) {
    return { modelId: raw };
  }
  return {
    providerInstanceId: raw.slice(0, sepIdx) || undefined,
    modelId: raw.slice(sepIdx + 2),
  };
}

export function buildModelCatalog(providers: T3ProviderCapability[]): ModelCatalogEntry[] {
  const entries: ModelCatalogEntry[] = [];
  for (const prov of providers) {
    const providerName = prov.displayName ?? prov.providerInstanceId;
    for (const mod of prov.models ?? []) {
      const effortOpt = mod.options?.find((o) =>
        (EFFORT_OPTION_KEYS as readonly string[]).includes(o.id),
      );
      const effortValues = (effortOpt?.values ?? [])
        .map((v) => String(v))
        .filter((v) => v.length > 0);
      const effortDefault =
        effortOpt?.default !== undefined ? String(effortOpt.default) : effortValues[0];
      const extraOptions: ModelExtraOptionSpec[] = [];
      for (const opt of mod.options ?? []) {
        if ((EFFORT_OPTION_KEYS as readonly string[]).includes(opt.id)) continue;
        const vals = (opt.values ?? []).filter(
          (v): v is string | boolean => typeof v === "string" || typeof v === "boolean",
        );
        if (vals.length < 2) continue;
        const defVal =
          typeof opt.default === "string" || typeof opt.default === "boolean"
            ? opt.default
            : vals[0];
        extraOptions.push({ id: opt.id, values: vals, defaultValue: defVal });
      }
      entries.push({
        providerInstanceId: prov.providerInstanceId,
        providerName,
        modelId: mod.id,
        label: mod.label ?? mod.id,
        favorite: Boolean(mod.favorite),
        effortOptionId: effortOpt?.id,
        effortValues,
        effortDefault,
        extraOptions,
      });
    }
  }
  entries.sort((a, b) => Number(b.favorite) - Number(a.favorite));
  return entries;
}

export function findCatalogEntry(
  catalog: ModelCatalogEntry[],
  providerInstanceId?: string,
  modelId?: string,
): ModelCatalogEntry | undefined {
  if (!modelId) return undefined;
  if (providerInstanceId) {
    return catalog.find(
      (e) => e.providerInstanceId === providerInstanceId && e.modelId === modelId,
    );
  }
  return catalog.find((e) => e.modelId === modelId);
}

export function pickEffortForEntry(
  entry: ModelCatalogEntry | undefined,
  preferredEffort?: string,
): string | undefined {
  if (!entry || entry.effortValues.length === 0) return undefined;
  if (preferredEffort && entry.effortValues.includes(preferredEffort)) {
    return preferredEffort;
  }
  return entry.effortDefault ?? entry.effortValues[0];
}

export function sanitizeExtraOptionsForEntry(
  entry: ModelCatalogEntry | undefined,
  raw?: Record<string, string | boolean>,
): Record<string, string | boolean> {
  if (!entry || !raw) return {};
  const out: Record<string, string | boolean> = {};
  for (const spec of entry.extraOptions) {
    const val = raw[spec.id];
    if (val !== undefined && spec.values.includes(val)) {
      out[spec.id] = val;
    }
  }
  return out;
}

export function cycleExtraOptionValue(
  entry: ModelCatalogEntry | undefined,
  optionId: string,
  current?: Record<string, string | boolean>,
): Record<string, string | boolean> {
  const next = sanitizeExtraOptionsForEntry(entry, current);
  if (!entry) return next;
  const spec = entry.extraOptions.find((o) => o.id === optionId);
  if (!spec || spec.values.length === 0) return next;
  const currentVal = next[optionId] ?? spec.defaultValue ?? spec.values[0];
  const idx = spec.values.indexOf(currentVal!);
  const nextVal = spec.values[(idx + 1) % spec.values.length]!;
  next[optionId] = nextVal;
  return next;
}

function formatExtraOptionLabel(id: string, val: string | boolean): { label: string; emoji?: string } {
  if (id === "fastMode") {
    return { label: `Fast: ${val ? "ON" : "OFF"}`, emoji: "⚡" };
  }
  if (id === "ultracode") {
    return { label: `Ultracode: ${val ? "ON" : "OFF"}`, emoji: "✨" };
  }
  if (id === "contextWindow") {
    return { label: `Ctx: ${String(val)}`, emoji: "📐" };
  }
  if (id === "thinking") {
    return { label: `Thinking: ${val ? "ON" : "OFF"}`, emoji: "🧠" };
  }
  if (id === "optimize_for") {
    return { label: `Opt: ${String(val)}`, emoji: "🎯" };
  }
  return {
    label: `${id}: ${typeof val === "boolean" ? (val ? "ON" : "OFF") : String(val)}`,
  };
}

function buildExtraOptionsRow(
  customIdPrefix: string,
  draftId: string,
  entry: ModelCatalogEntry | undefined,
  current?: Record<string, string | boolean>,
): ActionRowBuilder<MessageActionRowComponentBuilder> | undefined {
  if (!entry || entry.extraOptions.length === 0) return undefined;
  const row = new ActionRowBuilder<MessageActionRowComponentBuilder>();
  for (const spec of entry.extraOptions.slice(0, 5)) {
    const activeVal = current?.[spec.id] ?? spec.defaultValue ?? spec.values[0]!;
    const { label, emoji } = formatExtraOptionLabel(spec.id, activeVal);
    const isHighlighted =
      typeof activeVal === "boolean"
        ? activeVal
        : spec.defaultValue !== undefined && activeVal !== spec.defaultValue;
    const btn = new ButtonBuilder()
      .setCustomId(`${customIdPrefix}${draftId}:${spec.id}`.slice(0, 100))
      .setLabel(label.slice(0, 80))
      .setStyle(isHighlighted ? ButtonStyle.Primary : ButtonStyle.Secondary);
    if (emoji) btn.setEmoji(emoji);
    row.addComponents(btn);
  }
  return row;
}

function formatActiveExtraOptionsSummary(
  entry: ModelCatalogEntry | undefined,
  current?: Record<string, string | boolean>,
): string {
  if (!entry || entry.extraOptions.length === 0) return "";
  const parts: string[] = [];
  for (const spec of entry.extraOptions) {
    const val = current?.[spec.id] ?? spec.defaultValue;
    if (val === undefined) continue;
    if (typeof val === "boolean") {
      if (val) parts.push(`\`${spec.id}\``);
    } else if (spec.defaultValue === undefined || val !== spec.defaultValue) {
      parts.push(`\`${spec.id}=${val}\``);
    }
  }
  return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
}

export function resolveInitialSelection(params: {
  catalog: ModelCatalogEntry[];
  explicitProvider?: string;
  explicitModel?: string;
  explicitEffort?: string;
  userPreference?: UserModelPreference;
  project?: T3Project;
}): {
  providerInstanceId?: string;
  model?: string;
  effort?: string;
} {
  const { catalog, explicitProvider, explicitModel, explicitEffort, userPreference, project } =
    params;

  let chosen =
    findCatalogEntry(catalog, explicitProvider, explicitModel) ??
    findCatalogEntry(catalog, userPreference?.providerInstanceId, userPreference?.model);

  if (!chosen && project?.defaultModelSelection) {
    chosen = findCatalogEntry(
      catalog,
      project.defaultModelSelection.instanceId,
      project.defaultModelSelection.model,
    );
  }

  if (!chosen) {
    chosen = catalog[0];
  }

  if (!chosen) {
    return {
      providerInstanceId: explicitProvider,
      model: explicitModel,
      effort: explicitEffort,
    };
  }

  let projectDefaultEffort: string | undefined;
  if (project?.defaultModelSelection?.options && chosen.effortOptionId) {
    const rawOpts = project.defaultModelSelection.options;
    if (Array.isArray(rawOpts)) {
      const match = rawOpts.find((o) => o.id === chosen.effortOptionId);
      if (match?.value !== undefined) projectDefaultEffort = String(match.value);
    } else {
      const val = rawOpts[chosen.effortOptionId];
      if (val !== undefined) projectDefaultEffort = String(val);
    }
  }

  const preferredEffort =
    explicitEffort ??
    (userPreference?.providerInstanceId === chosen.providerInstanceId &&
    userPreference?.model === chosen.modelId
      ? userPreference.effort
      : undefined) ??
    projectDefaultEffort;

  return {
    providerInstanceId: chosen.providerInstanceId,
    model: chosen.modelId,
    effort: pickEffortForEntry(chosen, preferredEffort),
  };
}

export const PROVIDER_FILTER_ALL = "__all__";
const PROVIDER_FILTER_THRESHOLD = 15;

function getDistinctProviders(
  catalog: ModelCatalogEntry[],
): Array<{ providerInstanceId: string; providerName: string; count: number }> {
  const map = new Map<string, { providerInstanceId: string; providerName: string; count: number }>();
  for (const entry of catalog) {
    const existing = map.get(entry.providerInstanceId);
    if (existing) {
      existing.count++;
    } else {
      map.set(entry.providerInstanceId, {
        providerInstanceId: entry.providerInstanceId,
        providerName: entry.providerName,
        count: 1,
      });
    }
  }
  return Array.from(map.values());
}

function buildProviderFilterRow(
  customId: string,
  catalog: ModelCatalogEntry[],
  providerFilter?: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> | undefined {
  const providers = getDistinctProviders(catalog);
  if (providers.length <= 1) return undefined;
  if (!providerFilter && catalog.length <= PROVIDER_FILTER_THRESHOLD) return undefined;

  const activeFilter =
    providerFilter && providers.some((p) => p.providerInstanceId === providerFilter)
      ? providerFilter
      : PROVIDER_FILTER_ALL;

  const options: StringSelectMenuOptionBuilder[] = [
    new StringSelectMenuOptionBuilder()
      .setLabel(`All Providers (${catalog.length} models)`.slice(0, 100))
      .setDescription("Favorites first across all enabled providers")
      .setValue(PROVIDER_FILTER_ALL)
      .setDefault(activeFilter === PROVIDER_FILTER_ALL),
    ...providers.slice(0, 24).map((p) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(`${p.providerName} (${p.count} models)`.slice(0, 100))
        .setDescription(`Show only ${p.providerName} models`.slice(0, 100))
        .setValue(p.providerInstanceId.slice(0, 100))
        .setDefault(activeFilter === p.providerInstanceId),
    ),
  ];

  const menu = new StringSelectMenuBuilder()
    .setCustomId(customId)
    .setPlaceholder("Filter by provider…")
    .addOptions(options);
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu);
}

export function renderNewThreadPicker(
  draft: NewThreadDraft,
  catalog: ModelCatalogEntry[],
): {
  content: string;
  components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
} {
  const selected = findCatalogEntry(catalog, draft.providerInstanceId, draft.model);
  const activeEffort = pickEffortForEntry(selected, draft.effort);
  const filteredCatalog = draft.providerFilter
    ? catalog.filter((m) => m.providerInstanceId === draft.providerFilter)
    : catalog;
  const visibleCatalog = filteredCatalog.length > 0 ? filteredCatalog : catalog;

  const envPart = draft.environmentId
    ? `**Env:** \`${draft.environmentLabel ?? draft.environmentId}\` · `
    : "";
  const lines: string[] = [
    "🆕 **New T3 Code Thread**",
    `${envPart}**Project:** ${draft.projectTitle} · **Mode:** \`${draft.interactionMode}\`${draft.worktree ? ` · **Worktree:** \`${draft.worktree}\`` : ""}`,
  ];

  if (selected) {
    const effortPart =
      selected.effortValues.length > 0
        ? ` · **Effort:** \`${activeEffort ?? "default"}\``
        : " · **Effort:** *N/A*";
    const extraPart = formatActiveExtraOptionsSummary(selected, draft.extraOptions);
    lines.push(
      `**Model:** ${selected.favorite ? "⭐ " : ""}**${selected.label}** (\`${selected.providerInstanceId}/${selected.modelId}\`)${effortPart}${extraPart}`,
    );
  } else {
    lines.push("**Model:** *T3 Code default*");
  }

  if (draft.title) {
    lines.push(`**Title:** ${draft.title}`);
  }

  if (visibleCatalog.length > 25) {
    lines.push(
      `*Showing 25 of ${visibleCatalog.length} models — use the provider filter below to see all.*`,
    );
  }

  if (draft.prompt) {
    const preview =
      draft.prompt.length > 400 ? `${draft.prompt.slice(0, 400)}…` : draft.prompt;
    lines.push("", `> ${preview.replace(/\n/g, "\n> ")}`);
  } else {
    lines.push("", "*Pick your model & effort below, then click **Enter Prompt & Launch**.*");
  }

  const components: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];

  // Optional Provider filter row (shown when catalog has >15 models across multiple providers, or filter is active)
  const providerRow = buildProviderFilterRow(
    `${PICKER_CUSTOM_ID_PREFIX.provider}${draft.id}`,
    catalog,
    draft.providerFilter,
  );
  if (providerRow) {
    components.push(providerRow);
  }

  // Model dropdown (up to 25 options, ensuring the selected model is always included when matching filter)
  if (visibleCatalog.length > 0) {
    let menuModels = visibleCatalog.slice(0, 25);
    const selectedInVisible =
      selected &&
      visibleCatalog.some(
        (m) =>
          m.providerInstanceId === selected.providerInstanceId && m.modelId === selected.modelId,
      );
    if (
      selected &&
      selectedInVisible &&
      !menuModels.some(
        (m) =>
          m.providerInstanceId === selected.providerInstanceId && m.modelId === selected.modelId,
      )
    ) {
      menuModels = [selected, ...visibleCatalog.slice(0, 24)];
    }

    const modelMenu = new StringSelectMenuBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.model}${draft.id}`)
      .setPlaceholder("Select provider & model…")
      .addOptions(
        menuModels.map((m) => {
          const isSelected =
            selected?.providerInstanceId === m.providerInstanceId &&
            selected?.modelId === m.modelId;
          const descParts = [m.providerName, m.modelId];
          if (m.effortValues.length > 0) {
            descParts.push(`${m.effortValues.length} effort levels`);
          }
          return new StringSelectMenuOptionBuilder()
            .setLabel(`${m.favorite ? "⭐ " : ""}${m.label}`.slice(0, 100))
            .setDescription(descParts.join(" · ").slice(0, 100))
            .setValue(encodeModelKey(m.providerInstanceId, m.modelId).slice(0, 100))
            .setDefault(isSelected);
        }),
      );
    components.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(modelMenu),
    );
  }

  // Effort dropdown (dynamically populated from the selected model's supported values)
  if (selected && selected.effortValues.length > 0) {
    const effortMenu = new StringSelectMenuBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.effort}${draft.id}`)
      .setPlaceholder(`Select thinking effort (${selected.effortOptionId ?? "effort"})…`)
      .addOptions(
        selected.effortValues.slice(0, 25).map((val) => {
          const isDefaultOption = selected.effortDefault === val;
          return new StringSelectMenuOptionBuilder()
            .setLabel(`${val}${isDefaultOption ? " (default)" : ""}`.slice(0, 100))
            .setValue(val.slice(0, 100))
            .setDefault(activeEffort === val);
        }),
      );
    components.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(effortMenu),
    );
  }

  // Optional extra model toggles (fastMode, ultracode, contextWindow, etc.)
  const extraOptsRow = buildExtraOptionsRow(
    PICKER_CUSTOM_ID_PREFIX.option,
    draft.id,
    selected,
    draft.extraOptions,
  );
  if (extraOptsRow) {
    components.push(extraOptsRow);
  }

  // Action buttons (max 5 per row)
  const buttonRow = new ActionRowBuilder<MessageActionRowComponentBuilder>();
  if (draft.prompt) {
    buttonRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.launch}${draft.id}`)
        .setLabel("Launch Thread")
        .setEmoji("🚀")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.modal}${draft.id}`)
        .setLabel("Edit Prompt")
        .setEmoji("✏️")
        .setStyle(ButtonStyle.Secondary),
    );
  } else {
    buttonRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.modal}${draft.id}`)
        .setLabel("Enter Prompt & Launch")
        .setEmoji("🚀")
        .setStyle(ButtonStyle.Primary),
    );
  }

  buttonRow.addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.mode}${draft.id}`)
      .setLabel(`Mode: ${draft.interactionMode === "plan" ? "Plan" : "Default"}`)
      .setEmoji("📋")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.refresh}${draft.id}`)
      .setLabel("Refresh")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.cancel}${draft.id}`)
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Danger),
  );
  components.push(buttonRow);

  return {
    content: lines.join("\n"),
    components,
  };
}

export function buildNewThreadModal(draft: NewThreadDraft): ModalBuilder {
  const promptInput = new TextInputBuilder()
    .setCustomId("prompt")
    .setLabel("Prompt")
    .setPlaceholder("What should the T3 Code agent work on?")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(4000);

  if (draft.prompt) {
    promptInput.setValue(draft.prompt.slice(0, 4000));
  }

  const titleInput = new TextInputBuilder()
    .setCustomId("title")
    .setLabel("Thread title (optional)")
    .setPlaceholder("Leave blank to auto-generate")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(95);

  if (draft.title) {
    titleInput.setValue(draft.title.slice(0, 95));
  }

  return new ModalBuilder()
    .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.submit}${draft.id}`)
    .setTitle("New T3 Code Thread")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(promptInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(titleInput),
    );
}

export interface ModelSwitchDraft {
  id: string;
  userId: string;
  discordThreadId: string;
  t3ThreadId: string;
  environmentId?: string;
  environmentLabel?: string;
  providerFilter?: string;
  providerInstanceId?: string;
  model?: string;
  effort?: string;
  extraOptions?: Record<string, string | boolean>;
  createdAt: number;
  /** Snapshot used to re-render the switcher without waiting on MCP. */
  catalog?: ModelCatalogEntry[];
}

export function renderModelSwitcher(
  draft: ModelSwitchDraft,
  catalog: ModelCatalogEntry[],
): {
  content: string;
  components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
} {
  const selected = findCatalogEntry(catalog, draft.providerInstanceId, draft.model);
  const activeEffort = pickEffortForEntry(selected, draft.effort);
  const filteredCatalog = draft.providerFilter
    ? catalog.filter((m) => m.providerInstanceId === draft.providerFilter)
    : catalog;
  const visibleCatalog = filteredCatalog.length > 0 ? filteredCatalog : catalog;

  const envPart = draft.environmentId
    ? ` · **Env:** \`${draft.environmentLabel ?? draft.environmentId}\``
    : "";
  const extraPart = formatActiveExtraOptionsSummary(selected, draft.extraOptions);
  const lines: string[] = [
    `🎛️ **Switch Model & Effort**${envPart}`,
    selected
      ? `**Selected:** ${selected.favorite ? "⭐ " : ""}**${selected.label}** (\`${selected.providerInstanceId}/${selected.modelId}\`)${selected.effortValues.length > 0 ? ` · **Effort:** \`${activeEffort ?? "default"}\`` : " · **Effort:** *N/A*"}${extraPart}`
      : "**Selected:** *Choose a model below*",
  ];

  if (visibleCatalog.length > 25) {
    lines.push(
      `*Showing 25 of ${visibleCatalog.length} models — use the provider filter below to see all.*`,
    );
  }

  const components: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];

  const providerRow = buildProviderFilterRow(
    `${PICKER_CUSTOM_ID_PREFIX.switchProvider}${draft.id}`,
    catalog,
    draft.providerFilter,
  );
  if (providerRow) {
    components.push(providerRow);
  }

  if (visibleCatalog.length > 0) {
    let menuModels = visibleCatalog.slice(0, 25);
    const selectedInVisible =
      selected &&
      visibleCatalog.some(
        (m) =>
          m.providerInstanceId === selected.providerInstanceId && m.modelId === selected.modelId,
      );
    if (
      selected &&
      selectedInVisible &&
      !menuModels.some(
        (m) =>
          m.providerInstanceId === selected.providerInstanceId && m.modelId === selected.modelId,
      )
    ) {
      menuModels = [selected, ...visibleCatalog.slice(0, 24)];
    }

    const modelMenu = new StringSelectMenuBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.switchModel}${draft.id}`)
      .setPlaceholder("Select provider & model…")
      .addOptions(
        menuModels.map((m) => {
          const isSelected =
            selected?.providerInstanceId === m.providerInstanceId &&
            selected?.modelId === m.modelId;
          const descParts = [m.providerName, m.modelId];
          if (m.effortValues.length > 0) {
            descParts.push(`${m.effortValues.length} effort levels`);
          }
          return new StringSelectMenuOptionBuilder()
            .setLabel(`${m.favorite ? "⭐ " : ""}${m.label}`.slice(0, 100))
            .setDescription(descParts.join(" · ").slice(0, 100))
            .setValue(encodeModelKey(m.providerInstanceId, m.modelId).slice(0, 100))
            .setDefault(isSelected);
        }),
      );
    components.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(modelMenu),
    );
  }

  if (selected && selected.effortValues.length > 0) {
    const effortMenu = new StringSelectMenuBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.switchEffort}${draft.id}`)
      .setPlaceholder(`Select thinking effort (${selected.effortOptionId ?? "effort"})…`)
      .addOptions(
        selected.effortValues.slice(0, 25).map((val) => {
          const isDefaultOption = selected.effortDefault === val;
          return new StringSelectMenuOptionBuilder()
            .setLabel(`${val}${isDefaultOption ? " (default)" : ""}`.slice(0, 100))
            .setValue(val.slice(0, 100))
            .setDefault(activeEffort === val);
        }),
      );
    components.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(effortMenu),
    );
  }

  const extraOptsRow = buildExtraOptionsRow(
    PICKER_CUSTOM_ID_PREFIX.switchOption,
    draft.id,
    selected,
    draft.extraOptions,
  );
  if (extraOptsRow) {
    components.push(extraOptsRow);
  }

  const buttonRow = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.switchApply}${draft.id}`)
      .setLabel("Apply to Thread")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.switchRefresh}${draft.id}`)
      .setLabel("Refresh")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.switchCancel}${draft.id}`)
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Secondary),
  );
  components.push(buttonRow);

  return { content: lines.join("\n"), components };
}

export interface InspectSubagentButtonSpec {
  ref: string;
  label: string;
}

export function buildStopButtonRow(
  discordThreadId: string,
  inspectSubagents?: InspectSubagentButtonSpec[],
  browserUrl?: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  const row = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.stopTurn}${discordThreadId}`)
      .setLabel("Stop")
      .setEmoji("⏹️")
      .setStyle(ButtonStyle.Secondary),
  );
  const subCount = inspectSubagents?.length ?? 0;
  const reservedSlots = 1 + (browserUrl ? 1 : 0);
  if (subCount <= 5 - reservedSlots - 1) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.threadQueue}${discordThreadId}`)
        .setLabel("Queue")
        .setEmoji("📥")
        .setStyle(ButtonStyle.Secondary),
    );
  }
  if (browserUrl) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel("Open Browser")
        .setEmoji("🌐")
        .setStyle(ButtonStyle.Link)
        .setURL(browserUrl),
    );
  }
  if (inspectSubagents && inspectSubagents.length > 0) {
    // Discord allows at most 5 buttons per ActionRow.
    const remainingSlots = Math.max(0, 5 - row.components.length);
    for (const sub of inspectSubagents.slice(0, remainingSlots)) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.inspectSubagent}${sub.ref}`)
          .setLabel(sub.label.slice(0, 80))
          .setStyle(ButtonStyle.Primary),
      );
    }
  }
  return row;
}

export function buildCompletedTurnActionRow(
  discordThreadId: string,
  browserUrl?: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  const row = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.threadDone}${discordThreadId}`)
      .setLabel("Done")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.threadModels}${discordThreadId}`)
      .setLabel("Model")
      .setEmoji("🤖")
      .setStyle(ButtonStyle.Secondary),
  );
  if (browserUrl) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel("Open Browser")
        .setEmoji("🌐")
        .setStyle(ButtonStyle.Link)
        .setURL(browserUrl),
    );
  }
  return row;
}

export function buildUsageLimitActionRow(
  discordThreadId: string,
  hasDetectedReset: boolean,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.threadResume}${discordThreadId}`)
      .setLabel(hasDetectedReset ? "Resume at reset" : "Resume later…")
      .setEmoji("⏰")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.threadModels}${discordThreadId}`)
      .setLabel("Model")
      .setEmoji("🤖")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.threadDone}${discordThreadId}`)
      .setLabel("Done")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Secondary),
  );
}

export function buildScheduledResumeCancelRow(
  discordThreadId: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.threadResumeCancel}${discordThreadId}`)
      .setLabel("Cancel Auto-Resume")
      .setEmoji("✖️")
      .setStyle(ButtonStyle.Danger),
  );
}

export function buildResumeLaterModal(discordThreadId: string): ModalBuilder {
  const whenInput = new TextInputBuilder()
    .setCustomId("when")
    .setLabel("When to resume (duration or time)")
    .setPlaceholder("e.g. 4h26m, 45m, 20:25, 8:25pm")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(64);

  const promptInput = new TextInputBuilder()
    .setCustomId("prompt")
    .setLabel("Prompt to send (optional)")
    .setPlaceholder("Leave blank to continue where the agent & subagents stopped")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(4000);

  return new ModalBuilder()
    .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.threadResumeSubmit}${discordThreadId}`)
    .setTitle("Schedule Auto-Resume")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(whenInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(promptInput),
    );
}

export function buildQuickQueueModal(discordThreadId: string): ModalBuilder {
  const messageInput = new TextInputBuilder()
    .setCustomId("message")
    .setLabel("Follow-up message to queue")
    .setPlaceholder("Send this right after the current turn finishes (or immediately if idle)")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(4000);

  return new ModalBuilder()
    .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.threadQueueSubmit}${discordThreadId}`)
    .setTitle("Queue Follow-Up Message")
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(messageInput));
}

export function buildDashboardRefreshRow(): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(PICKER_CUSTOM_ID_PREFIX.dashboardRefresh)
      .setLabel("Refresh")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary),
  );
}

export interface PendingQuestionDraft {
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

export function buildQuestionButtonRows(
  draft: PendingQuestionDraft,
): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
  const capped = draft.options.slice(0, 10);
  for (let i = 0; i < capped.length; i += 5) {
    const slice = capped.slice(i, i + 5);
    const row = new ActionRowBuilder<MessageActionRowComponentBuilder>();
    slice.forEach((opt, offset) => {
      const idx = i + offset;
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.questionAnswer}${draft.id}:${idx}`)
          .setLabel(opt.label.slice(0, 80))
          .setStyle(idx === 0 ? ButtonStyle.Primary : ButtonStyle.Secondary),
      );
    });
    rows.push(row);
  }
  return rows;
}

export function buildSecretModal(discordThreadId: string): ModalBuilder {
  const labelInput = new TextInputBuilder()
    .setCustomId("label")
    .setLabel("Secret name / label (e.g. API_KEY, SUDO_PASS)")
    .setPlaceholder("e.g. STRIPE_API_KEY")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(80);

  const valueInput = new TextInputBuilder()
    .setCustomId("value")
    .setLabel("Secret value (never posted to Discord)")
    .setPlaceholder("Paste your secret here — saved to a 0600 file")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(4000);

  return new ModalBuilder()
    .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.secretSubmit}${discordThreadId}`)
    .setTitle("Send Secret to T3 Code")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(labelInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(valueInput),
    );
}

export interface QueueActionDraft {
  id: string;
  userId: string;
  discordThreadId: string;
  t3ThreadId: string;
  environmentId?: string;
  queuedRunId: string;
  preview: string;
  createdAt: number;
}

export function buildQueueActionRows(
  drafts: QueueActionDraft[],
): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
  return drafts.slice(0, 5).map((d, idx) =>
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.queueSteer}${d.id}`)
        .setLabel(drafts.length > 1 ? `#${idx + 1} Steer Now` : "Steer Now")
        .setEmoji("🚀")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.queueCancel}${d.id}`)
        .setLabel(drafts.length > 1 ? `#${idx + 1} Cancel` : "Cancel")
        .setEmoji("✖️")
        .setStyle(ButtonStyle.Danger),
    ),
  );
}

export interface ScheduleActionDraft {
  id: string;
  userId: string;
  scheduledTaskId: string;
  title: string;
  enabled: boolean;
  environmentId?: string;
  environmentLabel?: string;
  createdAt: number;
}

export function buildScheduleActionRows(
  drafts: ScheduleActionDraft[],
): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
  return drafts.slice(0, 5).map((d, idx) =>
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.scheduleRun}${d.id}`)
        .setLabel(`#${idx + 1} Run Now`)
        .setEmoji("▶️")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.scheduleToggle}${d.id}`)
        .setLabel(d.enabled ? `#${idx + 1} Pause` : `#${idx + 1} Resume`)
        .setEmoji(d.enabled ? "⏸️" : "🔁")
        .setStyle(d.enabled ? ButtonStyle.Secondary : ButtonStyle.Success),
    ),
  );
}
