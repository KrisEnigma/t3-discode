import { MessageFlags, type Attachment, type Message } from "discord.js";

export interface ForwardedSnapshotLike {
  content?: string | null;
  attachments?: Iterable<Attachment> | Map<string, Attachment> | { values(): Iterable<Attachment> };
  embeds?: ReadonlyArray<{
    title?: string | null;
    description?: string | null;
    url?: string | null;
    fields?: ReadonlyArray<{ name?: string | null; value?: string | null }>;
    footer?: { text?: string | null } | null;
  }>;
  components?: ReadonlyArray<unknown>;
  flags?: { has?(bit: number): boolean } | number | null;
}

export interface ExtractedMessageContent {
  /** Direct message text (trimmed). */
  directContent: string;
  /** Formatted block for any forwarded messageSnapshots text/embeds/components (empty if none). */
  forwardedText: string;
  /** All attachments: direct message attachments followed by forwarded snapshot attachments (deduped by id). */
  attachments: Attachment[];
  /** True when the direct message or any forwarded snapshot has the Discord voice-message flag. */
  isVoiceMessage: boolean;
}

function collectComponentText(nodes: ReadonlyArray<unknown> | undefined, out: string[]): void {
  if (!nodes || nodes.length === 0) return;
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const rec = node as Record<string, unknown>;
    if (typeof rec.content === "string" && rec.content.trim()) {
      out.push(rec.content.trim());
    }
    if (Array.isArray(rec.components)) {
      collectComponentText(rec.components, out);
    }
    if (rec.accessory && typeof rec.accessory === "object") {
      collectComponentText([rec.accessory], out);
    }
  }
}

function extractEmbedText(embeds: ForwardedSnapshotLike["embeds"]): string[] {
  if (!embeds || embeds.length === 0) return [];
  const parts: string[] = [];
  for (const embed of embeds) {
    const lines: string[] = [];
    if (embed.title?.trim()) lines.push(`**${embed.title.trim()}**`);
    if (embed.description?.trim()) lines.push(embed.description.trim());
    if (embed.fields && embed.fields.length > 0) {
      for (const field of embed.fields) {
        const name = field.name?.trim();
        const value = field.value?.trim();
        if (name && value) lines.push(`**${name}:** ${value}`);
        else if (value) lines.push(value);
      }
    }
    if (embed.url?.trim() && !lines.some((l) => l.includes(embed.url!.trim()))) {
      lines.push(embed.url.trim());
    }
    if (embed.footer?.text?.trim()) {
      lines.push(embed.footer.text.trim());
    }
    if (lines.length > 0) parts.push(lines.join("\n"));
  }
  return parts;
}

function iterateAttachments(
  raw: ForwardedSnapshotLike["attachments"],
): Attachment[] {
  if (!raw) return [];
  if (typeof (raw as { values?: unknown }).values === "function" && !(Array.isArray(raw))) {
    return Array.from((raw as { values(): Iterable<Attachment> }).values());
  }
  return Array.from(raw as Iterable<Attachment>);
}

function hasVoiceFlag(flags: ForwardedSnapshotLike["flags"]): boolean {
  if (!flags) return false;
  if (typeof flags === "number") {
    return (flags & MessageFlags.IsVoiceMessage) !== 0;
  }
  if (typeof flags.has === "function") {
    return flags.has(MessageFlags.IsVoiceMessage);
  }
  return false;
}

function extractSnapshotText(snapshot: ForwardedSnapshotLike): string {
  const sections: string[] = [];
  const text = snapshot.content?.trim();
  if (text) sections.push(text);

  const compText: string[] = [];
  collectComponentText(snapshot.components, compText);
  if (compText.length > 0) {
    const joined = compText.join("\n");
    if (!text || !text.includes(joined)) {
      sections.push(joined);
    }
  }

  const embedTexts = extractEmbedText(snapshot.embeds);
  for (const et of embedTexts) {
    if (!sections.some((s) => s.includes(et))) {
      sections.push(et);
    }
  }

  return sections.join("\n\n").trim();
}

/**
 * Extracts direct content/attachments plus any Discord forwarded message snapshots
 * (`message.messageSnapshots`) into a unified payload ready for T3 Code.
 */
export function extractDiscordMessagePayload(
  message: Pick<Message, "content" | "attachments" | "flags"> & {
    messageSnapshots?: { values(): Iterable<ForwardedSnapshotLike> } | Iterable<ForwardedSnapshotLike>;
  },
): ExtractedMessageContent {
  const directContent = message.content?.trim() ?? "";
  const attachments: Attachment[] = [];
  const seenAttachmentIds = new Set<string>();
  const addAttachment = (att: Attachment) => {
    if (att.id && seenAttachmentIds.has(att.id)) return;
    if (att.id) seenAttachmentIds.add(att.id);
    attachments.push(att);
  };

  for (const att of iterateAttachments(message.attachments)) {
    addAttachment(att);
  }

  let isVoiceMessage = hasVoiceFlag(message.flags);
  const snapshotTexts: string[] = [];

  if (message.messageSnapshots) {
    const snapshots =
      typeof (message.messageSnapshots as { values?: unknown }).values === "function" &&
      !Array.isArray(message.messageSnapshots)
        ? Array.from(
            (message.messageSnapshots as { values(): Iterable<ForwardedSnapshotLike> }).values(),
          )
        : Array.from(message.messageSnapshots as Iterable<ForwardedSnapshotLike>);

    for (const snap of snapshots) {
      if (hasVoiceFlag(snap.flags)) isVoiceMessage = true;
      for (const att of iterateAttachments(snap.attachments)) {
        addAttachment(att);
      }
      const snapText = extractSnapshotText(snap);
      if (snapText) {
        snapshotTexts.push(snapText);
      }
    }
  }

  let forwardedText = "";
  if (snapshotTexts.length === 1) {
    forwardedText = `[Forwarded Discord message]\n${snapshotTexts[0]}`;
  } else if (snapshotTexts.length > 1) {
    forwardedText = `[Forwarded Discord messages]\n${snapshotTexts.join("\n\n---\n\n")}`;
  }

  return {
    directContent,
    forwardedText,
    attachments,
    isVoiceMessage,
  };
}
