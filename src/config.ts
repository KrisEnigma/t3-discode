import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";
import type { LogLevel } from "./logger.js";
import { parseRemoteFileHosts, type RemoteFileHosts } from "./discord/remote-files.js";
import { isValidTimeZone, systemTimeZone } from "./time-zone.js";

dotenv.config();

const BaseEnvSchema = z.object({
  T3_MCP_URL: z.string().url().default("http://127.0.0.1:3773/mcp"),
  T3_WEB_URL: z.string().url().optional(),
  T3_USERDATA_DIR: z.string().optional(),
  CHROME_PATH: z.string().optional(),
  T3_OAUTH_SCOPES: z.string().default("orchestration:read orchestration:operate"),
  T3_OAUTH_CALLBACK_PORT: z.coerce.number().int().min(1024).max(65535).default(38491),
  T3_TOKEN_STORE_PATH: z.string().default("./data/mcp-oauth.json"),
  STATE_PATH: z.string().default("./data/state.json"),
  ACTIVE_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).max(30000).default(2500),
  EVENT_FALLBACK_POLL_MS: z.coerce.number().int().min(3000).max(60000).default(10000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type VoiceTranscriptionProvider = "auto" | "scribe" | "whisper" | "off";

const OptionalNonEmptyString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional(),
);

function expandHome(input: string): string {
  return input.replace(/^~(?=$|\/)/, os.homedir());
}

const BotEnvSchema = BaseEnvSchema.extend({
  VOICE_TRANSCRIBE_PROVIDER: z.enum(["auto", "scribe", "whisper", "off"]).default("auto"),
  ELEVENLABS_API_KEY: OptionalNonEmptyString,
  VOICE_TRANSCRIBE_LANGUAGE: OptionalNonEmptyString.pipe(z.string().min(2).optional()),
  WHISPER_PYTHON: OptionalNonEmptyString,
  TIMEZONE: OptionalNonEmptyString.refine(
    (value) => value === undefined || isValidTimeZone(value),
    "TIMEZONE must be a valid IANA time zone (e.g. Europe/Berlin)",
  ),
  REMOTE_FILE_SSH: OptionalNonEmptyString,
  UPDATE_COMMAND: OptionalNonEmptyString,
  LOCAL_ENV_LABEL: OptionalNonEmptyString.pipe(z.string().trim().max(40).optional()),
  USAGE_ENABLED: z.preprocess(
    (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
    z
      .enum(["true", "false", "1", "0", ""])
      .default("false")
      .transform((value) => value === "true" || value === "1"),
  ),
  DISCORD_TOKEN: z.string().min(20, "DISCORD_TOKEN is required"),
  DISCORD_CLIENT_ID: z.string().regex(/^\d{17,20}$/, "DISCORD_CLIENT_ID must be a Discord snowflake"),
  DISCORD_GUILD_ID: z.string().regex(/^\d{17,20}$/, "DISCORD_GUILD_ID must be a Discord snowflake"),
  DISCORD_ALLOWED_USER_IDS: z
    .string()
    .min(1, "DISCORD_ALLOWED_USER_IDS is required (comma-separated Discord user IDs)")
    .transform((raw) =>
      raw
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    )
    .refine(
      (ids) => ids.length > 0 && ids.every((id) => /^\d{17,20}$/.test(id)),
      "DISCORD_ALLOWED_USER_IDS must contain valid Discord user ID snowflakes",
    ),
});

export interface McpConfig {
  t3McpUrl: string;
  t3WebUrl?: string;
  t3UserdataDir?: string;
  chromePath?: string;
  oauthScopes: string;
  oauthCallbackPort: number;
  tokenStorePath: string;
  statePath: string;
  activePollIntervalMs: number;
  eventFallbackPollMs: number;
  logLevel: LogLevel;
}

export interface BotConfig extends McpConfig {
  discordToken: string;
  discordClientId: string;
  discordGuildId: string;
  allowedUserIds: ReadonlySet<string>;
  voiceTranscribeProvider: VoiceTranscriptionProvider;
  elevenlabsApiKey?: string;
  /** Undefined means auto-detect. */
  voiceTranscribeLanguage?: string;
  /** Undefined means local Whisper is not available. */
  whisperPythonPath?: string;
  timeZone: string;
  localEnvLabel?: string;
  /** SSH routes for reading media that lives on linked environments. */
  remoteFileHosts?: RemoteFileHosts;
  usageEnabled: boolean;
  /** Script run by /update. Undefined means there is no /update command. */
  updateCommand?: string;
}

function parseEnv<T extends z.ZodType>(schema: T, env: NodeJS.ProcessEnv): z.output<T> {
  const result = schema.safeParse(env);
  if (result.success) return result.data;
  const lines = result.error.issues.map((issue) => {
    const name = issue.path.join(".");
    return `  ${env[name] ? "" : "(missing) "}${name}: ${issue.message}`;
  });
  throw new Error(`Invalid settings, check your .env file:\n${lines.join("\n")}`);
}

function deriveT3WebUrl(explicitWebUrl: string | undefined, mcpUrl: string): string | undefined {
  if (explicitWebUrl) return explicitWebUrl.replace(/\/+$/, "");
  try {
    const parsed = new URL(mcpUrl);
    if (
      parsed.protocol === "https:" &&
      parsed.hostname !== "localhost" &&
      parsed.hostname !== "127.0.0.1" &&
      parsed.hostname !== "::1"
    ) {
      return parsed.origin;
    }
  } catch {
    // Ignore invalid URL
  }
  return undefined;
}

export function loadMcpConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const parsed = parseEnv(BaseEnvSchema, env);
  return {
    t3McpUrl: parsed.T3_MCP_URL,
    t3WebUrl: deriveT3WebUrl(parsed.T3_WEB_URL, parsed.T3_MCP_URL),
    t3UserdataDir: parsed.T3_USERDATA_DIR ? path.resolve(parsed.T3_USERDATA_DIR) : undefined,
    chromePath: parsed.CHROME_PATH,
    oauthScopes: parsed.T3_OAUTH_SCOPES,
    oauthCallbackPort: parsed.T3_OAUTH_CALLBACK_PORT,
    tokenStorePath: path.resolve(parsed.T3_TOKEN_STORE_PATH),
    statePath: path.resolve(parsed.STATE_PATH),
    activePollIntervalMs: parsed.ACTIVE_POLL_INTERVAL_MS,
    eventFallbackPollMs: parsed.EVENT_FALLBACK_POLL_MS,
    logLevel: parsed.LOG_LEVEL,
  };
}

export function loadBotConfig(env: NodeJS.ProcessEnv = process.env): BotConfig {
  const parsed = parseEnv(BotEnvSchema, env);
  return {
    remoteFileHosts: parseRemoteFileHosts(parsed.REMOTE_FILE_SSH),
    discordToken: parsed.DISCORD_TOKEN,
    discordClientId: parsed.DISCORD_CLIENT_ID,
    discordGuildId: parsed.DISCORD_GUILD_ID,
    allowedUserIds: new Set(parsed.DISCORD_ALLOWED_USER_IDS),
    t3McpUrl: parsed.T3_MCP_URL,
    t3WebUrl: deriveT3WebUrl(parsed.T3_WEB_URL, parsed.T3_MCP_URL),
    t3UserdataDir: parsed.T3_USERDATA_DIR ? path.resolve(parsed.T3_USERDATA_DIR) : undefined,
    chromePath: parsed.CHROME_PATH,
    oauthScopes: parsed.T3_OAUTH_SCOPES,
    oauthCallbackPort: parsed.T3_OAUTH_CALLBACK_PORT,
    tokenStorePath: path.resolve(parsed.T3_TOKEN_STORE_PATH),
    statePath: path.resolve(parsed.STATE_PATH),
    activePollIntervalMs: parsed.ACTIVE_POLL_INTERVAL_MS,
    eventFallbackPollMs: parsed.EVENT_FALLBACK_POLL_MS,
    logLevel: parsed.LOG_LEVEL,
    voiceTranscribeProvider: parsed.VOICE_TRANSCRIBE_PROVIDER,
    elevenlabsApiKey: parsed.ELEVENLABS_API_KEY,
    voiceTranscribeLanguage: parsed.VOICE_TRANSCRIBE_LANGUAGE,
    whisperPythonPath: parsed.WHISPER_PYTHON
      ? path.resolve(expandHome(parsed.WHISPER_PYTHON))
      : undefined,
    timeZone: parsed.TIMEZONE ?? systemTimeZone(),
    localEnvLabel: parsed.LOCAL_ENV_LABEL,
    usageEnabled: parsed.USAGE_ENABLED,
    updateCommand: parsed.UPDATE_COMMAND ? path.resolve(expandHome(parsed.UPDATE_COMMAND)) : undefined,
  };
}
