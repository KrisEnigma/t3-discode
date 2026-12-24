import { REST, Routes } from "discord.js";
import { loadBotConfig } from "../config.js";
import { buildSlashCommands } from "../discord/commands.js";

async function main(): Promise<void> {
  const config = loadBotConfig();
  const commands = buildSlashCommands({
    usageEnabled: config.usageEnabled,
    updateEnabled: Boolean(config.updateCommand),
  });
  const rest = new REST({ version: "10" }).setToken(config.discordToken);

  console.log(
    `Registering ${commands.length} slash commands to guild ${config.discordGuildId}...`,
  );
  await rest.put(
    Routes.applicationGuildCommands(config.discordClientId, config.discordGuildId),
    { body: commands },
  );
  console.log(`✅ Registered ${commands.length} slash commands successfully.`);
}

main().catch((err) => {
  console.error("Failed to register Discord commands:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
