import { describe, expect, it } from "vitest";
import { formatModelOptions } from "../src/discord/bridge.js";
import type { T3ProviderCapability } from "../src/mcp/client.js";
import {
  buildModelCatalog,
  buildNewThreadModal,
  buildQuestionButtonRows,
  buildStopButtonRow,
  cycleExtraOptionValue,
  decodeModelKey,
  encodeModelKey,
  pickEffortForEntry,
  renderModelSwitcher,
  renderNewThreadPicker,
  resolveInitialSelection,
  type ModelSwitchDraft,
  type NewThreadDraft,
  type PendingQuestionDraft,
} from "../src/discord/new-thread-picker.js";

const SAMPLE_PROVIDERS: T3ProviderCapability[] = [
  {
    providerInstanceId: "claudeAgent",
    displayName: "Claude",
    models: [
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        favorite: true,
        options: [
          {
            id: "effort",
            values: ["low", "medium", "high", "xhigh", "max", "ultrathink"],
            default: "medium",
          },
        ],
      },
      {
        id: "claude-haiku-5-5",
        label: "Claude Haiku 5.5",
        favorite: false,
        options: [{ id: "effort", values: ["low", "medium", "high"], default: "medium" }],
      },
    ],
  },
  {
    providerInstanceId: "antigravity",
    displayName: "Antigravity",
    models: [
      {
        id: "gemini-4-neon",
        label: "Gemini 4 Neon",
        favorite: true,
        options: [
          {
            id: "thought_level",
            values: ["low", "medium", "high", "xhigh"],
            default: "high",
          },
        ],
      },
      {
        id: "gemini-pro-orchestrator-neon",
        label: "Orchestrator (Neon)",
        favorite: true,
      },
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        favorite: false,
        options: [{ id: "thought_level", values: ["low", "medium", "high"], default: "medium" }],
      },
    ],
  },
];

describe("new-thread-picker", () => {
  it("encodes and decodes provider::model keys without ambiguity", () => {
    const key = encodeModelKey("antigravity", "claude-opus-5-5");
    expect(key).toBe("antigravity::claude-opus-5-5");
    expect(decodeModelKey(key)).toEqual({
      providerInstanceId: "antigravity",
      modelId: "claude-opus-5-5",
    });
    expect(decodeModelKey("claude-opus-5-5")).toEqual({
      modelId: "claude-opus-5-5",
    });
  });

  it("builds a favorites-first catalog with per-model effort metadata", () => {
    const catalog = buildModelCatalog(SAMPLE_PROVIDERS);
    expect(catalog.map((m) => `${m.providerInstanceId}/${m.modelId}`)).toEqual([
      "claudeAgent/claude-opus-5-5",
      "antigravity/gemini-4-neon",
      "antigravity/gemini-pro-orchestrator-neon",
      "claudeAgent/claude-haiku-5-5",
      "antigravity/claude-opus-5-5",
    ]);
    expect(catalog[0]?.effortOptionId).toBe("effort");
    expect(catalog[1]?.effortOptionId).toBe("thought_level");
    expect(catalog[2]?.effortValues).toEqual([]);
  });

  it("resolves initial selection prioritizing explicit > user preference > project default > first favorite", () => {
    const catalog = buildModelCatalog(SAMPLE_PROVIDERS);

    // 1. Saved user preference wins over project default and first favorite
    const fromPref = resolveInitialSelection({
      catalog,
      userPreference: {
        providerInstanceId: "antigravity",
        model: "gemini-4-neon",
        effort: "xhigh",
        updatedAt: new Date().toISOString(),
      },
    });
    expect(fromPref).toEqual({
      providerInstanceId: "antigravity",
      model: "gemini-4-neon",
      effort: "xhigh",
    });

    // 2. Explicit args override user preference
    const fromExplicit = resolveInitialSelection({
      catalog,
      explicitProvider: "claudeAgent",
      explicitModel: "claude-opus-5-5",
      explicitEffort: "ultrathink",
      userPreference: {
        providerInstanceId: "antigravity",
        model: "gemini-4-neon",
        effort: "xhigh",
        updatedAt: new Date().toISOString(),
      },
    });
    expect(fromExplicit).toEqual({
      providerInstanceId: "claudeAgent",
      model: "claude-opus-5-5",
      effort: "ultrathink",
    });

    // 3. Switching to a model that does not support previous effort falls back to model default
    const antigravityOpus = catalog.find(
      (m) => m.providerInstanceId === "antigravity" && m.modelId === "claude-opus-5-5",
    );
    expect(pickEffortForEntry(antigravityOpus, "ultrathink")).toBe("medium");
    expect(pickEffortForEntry(antigravityOpus, "high")).toBe("high");
  });

  it("renders model dropdown, dynamic effort dropdown, and appropriate action buttons", () => {
    const catalog = buildModelCatalog(SAMPLE_PROVIDERS);

    const draftWithoutPrompt: NewThreadDraft = {
      id: "abc123",
      userId: "u1",
      channelId: "c1",
      projectTitle: "t3-discode",
      providerInstanceId: "claudeAgent",
      model: "claude-opus-5-5",
      effort: "ultrathink",
      interactionMode: "default",
      createdAt: Date.now(),
    };
    const renderedNoPrompt = renderNewThreadPicker(draftWithoutPrompt, catalog);
    // Row 1: model select, Row 2: effort select, Row 3: buttons
    expect(renderedNoPrompt.components).toHaveLength(3);
    expect(renderedNoPrompt.content).toContain("Claude Opus 5.5");
    expect(renderedNoPrompt.content).toContain("`ultrathink`");
    const btnJsonNoPrompt = renderedNoPrompt.components[2]!.toJSON();
    expect(btnJsonNoPrompt.components.map((c) => "label" in c ? c.label : "")).toEqual([
      "Enter Prompt & Launch",
      "Mode: Default",
      "Refresh",
      "Cancel",
    ]);

    // Model with no effort options omits the effort dropdown row
    const draftNoEffort: NewThreadDraft = {
      ...draftWithoutPrompt,
      providerInstanceId: "antigravity",
      model: "gemini-pro-orchestrator-neon",
      effort: undefined,
      prompt: "Refactor the tests",
      interactionMode: "plan",
    };
    const renderedNoEffort = renderNewThreadPicker(draftNoEffort, catalog);
    expect(renderedNoEffort.components).toHaveLength(2);
    expect(renderedNoEffort.content).toContain("Effort:** *N/A*");
    const btnJsonWithPrompt = renderedNoEffort.components[1]!.toJSON();
    expect(btnJsonWithPrompt.components.map((c) => "label" in c ? c.label : "")).toEqual([
      "Launch Thread",
      "Edit Prompt",
      "Mode: Plan",
      "Refresh",
      "Cancel",
    ]);

    // Modal carries draft customId and pre-filled prompt
    const modalJson = buildNewThreadModal(draftNoEffort).toJSON();
    expect(modalJson.custom_id).toBe("t3_new_submit:abc123");
    expect(modalJson.components).toHaveLength(2);
  });

  it("renders model switcher, 1-tap stop button, and clickable question button rows", () => {
    const catalog = buildModelCatalog(SAMPLE_PROVIDERS);
    const swDraft: ModelSwitchDraft = {
      id: "sw1",
      userId: "u1",
      discordThreadId: "dt1",
      t3ThreadId: "t3-1",
      providerInstanceId: "antigravity",
      model: "gemini-4-neon",
      effort: "high",
      createdAt: Date.now(),
    };
    const rendered = renderModelSwitcher(swDraft, catalog);
    expect(rendered.components).toHaveLength(3);
    expect(rendered.content).toContain("Gemini 4 Neon");
    expect(rendered.content).toContain("`high`");

    const stopRow = buildStopButtonRow("dt1").toJSON();
    expect(stopRow.components).toHaveLength(2);
    expect("custom_id" in stopRow.components[0]! && stopRow.components[0]!.custom_id).toBe(
      "t3_stop_turn:dt1",
    );
    expect("custom_id" in stopRow.components[1]! && stopRow.components[1]!.custom_id).toBe(
      "t3_th_queue:dt1",
    );

    const qDraft: PendingQuestionDraft = {
      id: "q1",
      userId: "u1",
      discordThreadId: "dt1",
      t3ThreadId: "t3-1",
      requestId: "req-1",
      questionId: "q0",
      options: [
        { label: "Option A", value: "Option A" },
        { label: "Option B", value: "Option B" },
        { label: "Option C", value: "Option C" },
        { label: "Option D", value: "Option D" },
        { label: "Option E", value: "Option E" },
        { label: "Option F", value: "Option F" },
      ],
      createdAt: Date.now(),
    };
    const qRows = buildQuestionButtonRows(qDraft);
    expect(qRows).toHaveLength(2);
    expect(qRows[0]!.toJSON().components).toHaveLength(5);
    expect(qRows[1]!.toJSON().components).toHaveLength(1);
  });

  it("adds a provider filter row when >15 models exist and exposes models beyond Discord's 25-option cap", () => {
    const largeProviders: T3ProviderCapability[] = [
      {
        providerInstanceId: "cursor",
        displayName: "Grok Build",
        models: Array.from({ length: 26 }, (_, i) => ({
          id: `grok-model-${i}`,
          label: `Grok Model ${i}`,
          options:
            i === 0
              ? [{ id: "reasoning_effort", values: ["low", "medium", "high", "xhigh"], default: "xhigh" }]
              : undefined,
        })),
      },
      {
        providerInstanceId: "antigravity",
        displayName: "Antigravity",
        models: [
          {
            id: "gemini-helium",
            label: "Gemini Helium",
            options: [{ id: "thought_level", values: ["low", "medium", "high", "xhigh"], default: "high" }],
          },
        ],
      },
    ];
    const catalog = buildModelCatalog(largeProviders);
    // Verify snake_case reasoning_effort is recognized
    expect(catalog[0]?.effortOptionId).toBe("reasoning_effort");
    expect(catalog[0]?.effortValues).toEqual(["low", "medium", "high", "xhigh"]);

    // Unfiltered: shows provider filter row + truncation note
    const draftAll: NewThreadDraft = {
      id: "big1",
      userId: "u1",
      channelId: "c1",
      projectTitle: "demo",
      providerInstanceId: "cursor",
      model: "grok-model-0",
      effort: "xhigh",
      interactionMode: "default",
      createdAt: Date.now(),
    };
    const renderedAll = renderNewThreadPicker(draftAll, catalog);
    // Row 0: provider filter, Row 1: model select (25 max), Row 2: effort select, Row 3: buttons
    expect(renderedAll.components).toHaveLength(4);
    expect(renderedAll.content).toContain("Showing 25 of 27 models");

    // Filtered to antigravity: Gemini Helium is right at index 0
    const draftFiltered: NewThreadDraft = {
      ...draftAll,
      providerFilter: "antigravity",
      providerInstanceId: "antigravity",
      model: "gemini-helium",
      effort: "high",
    };
    const renderedFiltered = renderNewThreadPicker(draftFiltered, catalog);
    expect(renderedFiltered.components).toHaveLength(4);
    expect(renderedFiltered.content).not.toContain("Showing 25 of");
    const modelMenuJson = renderedFiltered.components[1]!.toJSON().components[0]!;
    expect("options" in modelMenuJson && modelMenuJson.options.map((o) => o.value)).toEqual([
      "antigravity::gemini-helium",
    ]);
  });

  it("renders and cycles extra model options (ultracode, fastMode, contextWindow)", () => {
    const providersWithExtras: T3ProviderCapability[] = [
      {
        providerInstanceId: "claudeAgent",
        displayName: "Claude",
        models: [
          {
            id: "claude-opus-5-5",
            label: "Claude Opus 5.5",
            favorite: true,
            options: [
              { id: "effort", values: ["low", "medium", "high"], default: "medium" },
              { id: "ultracode", values: [false, true] },
              { id: "fastMode", values: [false, true] },
            ],
          },
        ],
      },
      {
        providerInstanceId: "cursor",
        displayName: "Grok Build",
        models: [
          {
            id: "grok-4.7",
            label: "Grok 4.7",
            options: [
              { id: "reasoning_effort", values: ["low", "high", "xhigh"], default: "xhigh" },
              { id: "contextWindow", values: ["256k", "500k"], default: "256k" },
              { id: "fastMode", values: [false, true], default: false },
            ],
          },
        ],
      },
    ];
    const catalog = buildModelCatalog(providersWithExtras);
    const opus = catalog.find((m) => m.modelId === "claude-opus-5-5")!;
    expect(opus.extraOptions.map((o) => o.id)).toEqual(["ultracode", "fastMode"]);

    const toggled = cycleExtraOptionValue(opus, "ultracode", {});
    expect(toggled).toEqual({ ultracode: true });

    const draft: NewThreadDraft = {
      id: "ext1",
      userId: "u1",
      channelId: "c1",
      projectTitle: "demo",
      providerInstanceId: "claudeAgent",
      model: "claude-opus-5-5",
      effort: "high",
      extraOptions: toggled,
      interactionMode: "default",
      createdAt: Date.now(),
    };
    const rendered = renderNewThreadPicker(draft, catalog);
    // Row 0: model select, Row 1: effort select, Row 2: extra options buttons, Row 3: action buttons
    expect(rendered.components).toHaveLength(4);
    expect(rendered.content).toContain("`ultracode`");
    const extraBtnLabels = rendered.components[2]!
      .toJSON()
      .components.map((c) => ("label" in c ? c.label : ""));
    expect(extraBtnLabels).toEqual(["Ultracode: ON", "Fast: OFF"]);

    const grok = catalog.find((m) => m.modelId === "grok-4.7")!;
    expect(cycleExtraOptionValue(grok, "contextWindow", {})).toEqual({ contextWindow: "500k" });
  });
});

describe("formatModelOptions", () => {
  it("shows options in both shapes T3 Code uses", () => {
    expect(formatModelOptions([{ id: "effort", value: "high" }])).toBe(" (effort=high)");
    expect(formatModelOptions({ effort: "high", fast: true })).toBe(" (effort=high, fast=true)");
    expect(formatModelOptions([])).toBe("");
    expect(formatModelOptions(undefined)).toBe("");
  });
});
