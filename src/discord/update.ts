import { execFile } from "node:child_process";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import { PICKER_CUSTOM_ID_PREFIX } from "./new-thread-picker.js";

export const UPDATE_CONFIRMATION = [
  "⬆️ **Update T3 Code and the providers on every machine?**",
  "-# T3 Code restarts. Running turns are interrupted, then resume if auto-resume is on in T3 Code.",
].join("\n");

export function buildUpdateRow(): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.update}go`)
      .setLabel("Update")
      .setEmoji("⬆️")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`${PICKER_CUSTOM_ID_PREFIX.update}cancel`)
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Secondary),
  );
}

/** Runs the owner's update script. It never rejects: a failure is part of the report. */
export function runUpdateCommand(
  command: string,
  args: string[] = [],
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 45 * 60_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const output = stdout.trim() || stderr.trim() || error?.message || "";
      resolve({ ok: !error, output });
    });
  });
}

/** One Discord message with the script's output; keeps the end if it is too long. */
export function formatUpdateReport(title: string, result: { ok: boolean; output: string }): string {
  const output = result.output.replaceAll("```", "'''").slice(-1800);
  const head = `${result.ok ? "✅" : "⚠️"} **${title}${result.ok ? "" : " (with errors)"}**`;
  return output ? `${head}\n\`\`\`\n${output}\n\`\`\`` : head;
}
