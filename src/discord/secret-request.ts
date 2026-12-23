import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import type { T3ThreadReadResult } from "../mcp/client.js";
import { PICKER_CUSTOM_ID_PREFIX } from "./new-thread-picker.js";

/** Discord allows five text inputs per modal. */
const MAX_MODAL_INPUTS = 5;

export interface SecretField {
  name: string;
  label: string;
  placeholder?: string;
  secret: boolean;
  optional: boolean;
}

export type SecretRequestState = "waiting" | "saved" | "declined" | "closed";

export interface SecretRequest {
  itemId: string;
  state: SecretRequestState;
  label: string;
  reason?: string;
  url?: string;
  fields: SecretField[];
}

export interface SecretValue {
  name: string;
  value: string;
}

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

function requestState(status: string, text: string): SecretRequestState {
  // T3 Code's text ends in the outcome, e.g. "Asked the user for API key: declined."
  if (/: declined\.?$/.test(text.trim())) return "declined";
  if (status === "completed") return "saved";
  if (status === "cancelled" || status === "failed" || status === "interrupted") return "closed";
  return "waiting";
}

function httpUrl(value: unknown): string | undefined {
  const raw = str(value);
  if (!raw || raw.length > 512 || !URL.canParse(raw)) return undefined;
  return /^https?:$/.test(new URL(raw).protocol) ? raw : undefined;
}

/** `request_secret` tool inputs in the thread, which carry the reason and fields. */
function secretToolInputs(readRes: T3ThreadReadResult): Record<string, unknown>[] {
  const inputs: Record<string, unknown>[] = [];
  for (const item of readRes.items ?? readRes.messages ?? []) {
    const text = item.text ?? item.content;
    if (typeof text !== "string" || !text.includes("request_secret")) continue;
    try {
      const parsed = JSON.parse(text) as { toolName?: unknown; input?: unknown };
      if (
        typeof parsed.toolName === "string" &&
        parsed.toolName.endsWith("request_secret") &&
        parsed.input &&
        typeof parsed.input === "object"
      ) {
        inputs.push(parsed.input as Record<string, unknown>);
      }
    } catch {
      // Not a tool call, or cut off: the label alone is enough to ask.
    }
  }
  return inputs;
}

/** Finds the secret requests in a thread's activity, oldest first. */
export function extractSecretRequests(readRes: T3ThreadReadResult): SecretRequest[] {
  const items = (readRes.items ?? readRes.messages ?? []).filter(
    (item) => item.type === "secret_request" && (item.itemId ?? item.id),
  );
  if (items.length === 0) return [];
  const inputs = secretToolInputs(readRes);
  return items.map((item) => {
    const label = str(item.title) ?? "Secret";
    const input = inputs.filter((candidate) => str(candidate.label) === label).pop() ?? {};
    const fields = (Array.isArray(input.fields) ? input.fields : []).flatMap(
      (raw): SecretField[] => {
        const field = (raw ?? {}) as Record<string, unknown>;
        const name = str(field.name);
        if (!name) return [];
        return [
          {
            name,
            label: str(field.label) ?? name,
            placeholder: str(field.placeholder),
            secret: field.secret !== false,
            optional: field.optional === true,
          },
        ];
      },
    );
    return {
      itemId: (item.itemId ?? item.id)!,
      state: requestState(String(item.status ?? "").toLowerCase(), item.text ?? ""),
      label,
      reason: str(input.reason),
      url: httpUrl(input.url),
      fields:
        fields.length > 0
          ? fields
          : [
              {
                name: "value",
                label,
                placeholder: str(input.placeholder),
                secret: true,
                optional: false,
              },
            ],
    };
  });
}

export function formatSecretRequestCard(request: SecretRequest, mentionPrefix = ""): string {
  const reason = request.reason ? `\n> ${request.reason.replace(/\s+/g, " ").slice(0, 900)}` : "";
  const heading = `**${request.label.replace(/\s+/g, " ").slice(0, 200)}**${reason}`;
  switch (request.state) {
    case "waiting":
      return `🔑 ${mentionPrefix}**Agent needs a secret**\n${heading}\n-# Opens a private box. What you type goes to the agent and is not posted in this thread.`;
    case "saved":
      return `🔒 **Secret provided**\n${heading}`;
    case "declined":
      return `🚫 **Secret request declined**\n${heading}`;
    case "closed":
      return `⌛ **Secret request closed**\n${heading}\n-# The agent is no longer waiting. Use \`/secret\` to send one anyway.`;
  }
}

export function buildSecretRequestRow(
  draftId: string,
  url?: string,
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  const row = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.secretEnter}${draftId}`)
      .setLabel("Enter secret")
      .setEmoji("🔑")
      .setStyle(ButtonStyle.Primary),
  );
  if (url) {
    row.addComponents(
      new ButtonBuilder().setLabel("Open page").setURL(url).setStyle(ButtonStyle.Link),
    );
  }
  return row.addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.secretDecline}${draftId}`)
      .setLabel("Decline")
      .setStyle(ButtonStyle.Secondary),
  );
}

/** One input per value, or a single `name=value` box when there are too many. */
export function buildSecretRequestModal(draftId: string, request: SecretRequest): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.secretAnswer}${draftId}`)
    .setTitle("Send secret to the agent");
  const inputs =
    request.fields.length > MAX_MODAL_INPUTS
      ? [
          new TextInputBuilder()
            .setCustomId("all")
            .setLabel("One per line, as name=value")
            .setStyle(TextInputStyle.Paragraph)
            .setValue(request.fields.map((field) => `${field.name}=`).join("\n").slice(0, 4000))
            .setRequired(true)
            .setMaxLength(4000),
        ]
      : request.fields.map((field, index) => {
          const input = new TextInputBuilder()
            .setCustomId(`f${index}`)
            .setLabel(field.label.slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setRequired(!field.optional)
            .setMaxLength(4000);
          if (field.placeholder) input.setPlaceholder(field.placeholder.slice(0, 100));
          return input;
        });
  return modal.addComponents(
    ...inputs.map((input) => new ActionRowBuilder<TextInputBuilder>().addComponents(input)),
  );
}

/** Reads the submitted box back into named values; `missing` lists required ones left empty. */
export function readSecretRequestValues(
  request: SecretRequest,
  getValue: (customId: string) => string,
): { values: SecretValue[]; missing: string[] } {
  const entered = new Map<string, string>();
  if (request.fields.length > MAX_MODAL_INPUTS) {
    for (const line of getValue("all").split(/\r?\n/)) {
      const eq = line.indexOf("=");
      if (eq > 0) entered.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
    }
  } else {
    request.fields.forEach((field, index) => entered.set(field.name, getValue(`f${index}`)));
  }
  const values: SecretValue[] = [];
  const missing: string[] = [];
  for (const field of request.fields) {
    const value = entered.get(field.name);
    if (value) values.push({ name: field.name, value });
    else if (!field.optional) missing.push(field.name);
  }
  return { values, missing };
}

export function formatSecretAnswer(
  label: string,
  files: ReadonlyArray<{ name: string; path: string }>,
): string {
  const list = files.map((file) => `- ${file.name}: ${file.path}`).join("\n");
  return `[The user answered your request_secret for "${label}" from Discord. Your turn was restarted to deliver it, so the request reads as cancelled: do not ask again, and continue where you left off. Each value is in its own private file:\n${list}\nRead each value from its file only inside the command that needs it, and delete the file right after use. Never print a value or repeat it in chat.]`;
}

export function formatSecretDecline(label: string): string {
  return `[The user declined your request_secret for "${label}" from Discord. Your turn was restarted to tell you. Do not ask for it in chat or another way. Say what is blocked and go on without it.]`;
}
