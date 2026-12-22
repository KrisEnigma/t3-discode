import { loadBotConfig } from "./config.js";
import { DiscordT3Bridge } from "./discord/bridge.js";
import { Logger } from "./logger.js";
import { T3McpClient } from "./mcp/client.js";
import { T3McpEventSubscriber } from "./mcp/events.js";
import { OAuthTokenStore } from "./mcp/oauth.js";
import { StateStore } from "./state/store.js";

async function main(): Promise<void> {
  const config = loadBotConfig();
  const logger = new Logger(config.logLevel);

  const tokenStore = new OAuthTokenStore(config.tokenStorePath);
  const storedAuth = await tokenStore.load();
  if (!storedAuth) {
    logger.error(
      "Missing T3 Code MCP OAuth credentials. Run `npm run auth` first to pair this bot with T3 Code.",
    );
    process.exit(1);
  }

  const stateStore = new StateStore(config.statePath);
  await stateStore.load();
  logger.info("Loaded persistent state", {
    mappedThreads: stateStore.listThreadBindings().length,
  });

  const getAccessToken = () => tokenStore.getValidAccessToken();
  const mcpClient = new T3McpClient(config.t3McpUrl, getAccessToken, logger);
  await mcpClient.initialize();

  const bridge = new DiscordT3Bridge(config, mcpClient, stateStore, logger);
  const events = new T3McpEventSubscriber(
    mcpClient,
    getAccessToken,
    stateStore,
    (eventType, occ) => bridge.handleMilestoneEvent(eventType, occ),
    logger,
    config.eventFallbackPollMs,
  );

  await bridge.start();
  await events.start();

  const shutdown = async (signal: string): Promise<void> => {
    logger.info(`Received ${signal}, shutting down gracefully...`);
    events.stop();
    await bridge.stop();
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Fatal startup error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
