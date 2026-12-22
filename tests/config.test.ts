import { describe, expect, it, vi } from "vitest";
import { loadBotConfig } from "../src/config.js";
import { DiscordT3Bridge } from "../src/discord/bridge.js";
import { buildSlashCommands } from "../src/discord/commands.js";
import { isLocalEnvInput, localEnvHeading, localEnvLabel, localEnvTag } from "../src/discord/local-env.js";
import { buildOpsDashboardEmbed } from "../src/discord/ops.js";
import { formatResetCountdown } from "../src/discord/usage.js";
import { VoiceTranscriber } from "../src/discord/voice.js";
import { systemTimeZone } from "../src/time-zone.js";

const required = {
  DISCORD_TOKEN: "x".repeat(24),
  DISCORD_CLIENT_ID: "123456789012345678",
  DISCORD_GUILD_ID: "123456789012345678",
  DISCORD_ALLOWED_USER_IDS: "123456789012345678",
};

describe("generic defaults", () => {
  it("uses the system time zone, a plain local label, and /usage off", () => {
    for (const env of [required, { ...required, TIMEZONE: "", LOCAL_ENV_LABEL: "", USAGE_ENABLED: "" }]) {
      const config = loadBotConfig(env);
      expect(config.timeZone).toBe(systemTimeZone());
      expect(config.localEnvLabel).toBeUndefined();
      expect(config.usageEnabled).toBe(false);
    }
  });

  it("reads the overrides and rejects an invalid time zone", () => {
    const config = loadBotConfig({
      ...required,
      TIMEZONE: "Asia/Tokyo",
      LOCAL_ENV_LABEL: "Server",
      USAGE_ENABLED: "true",
    });
    expect(config).toMatchObject({ timeZone: "Asia/Tokyo", localEnvLabel: "Server", usageEnabled: true });
    expect(() => loadBotConfig({ ...required, TIMEZONE: "Mars/Olympus" })).toThrow(/TIMEZONE/);
  });

  it("lists every invalid setting in a readable error", () => {
    expect(() => loadBotConfig({ ...required, DISCORD_TOKEN: undefined, DISCORD_GUILD_ID: "abc" })).toThrow(
      /check your \.env file:\n  \(missing\) DISCORD_TOKEN: .*\n  DISCORD_GUILD_ID: /,
    );
  });

  it("formats reset times in the given zone", () => {
    const now = Date.parse("2026-12-18T00:00:00Z");
    expect(formatResetCountdown("2026-12-18T03:30:00Z", now, "Asia/Tokyo")).toBe("resets in 3h 30m (12:30)");
  });

  it("names the local environment from LOCAL_ENV_LABEL", () => {
    expect([localEnvLabel(), localEnvHeading(), localEnvTag()]).toEqual(["Local", "Local", "local"]);
    expect([localEnvLabel("Server"), localEnvHeading("Server"), localEnvTag("Server")]).toEqual([
      "Local (Server)",
      "Server (Local)",
      "server",
    ]);
    expect(isLocalEnvInput("SERVER", "Server")).toBe(true);
    expect(isLocalEnvInput("server")).toBe(false);
    expect(isLocalEnvInput("default")).toBe(true);
  });

  it("tags unlabelled dashboard threads with the local tag", () => {
    const { embed } = buildOpsDashboardEmbed({
      environments: [],
      threads: [
        {
          discordThreadId: "111",
          discordChannelId: "222",
          t3ThreadId: "t1",
          lastReadPosition: 0,
          createdByUserId: "u1",
          createdAt: "2026-12-18T00:00:00.000Z",
          updatedAt: "2026-12-18T00:00:00.000Z",
        },
      ],
      activeT3ThreadIds: new Set(),
      localEnvTag: "server",
    });
    expect(JSON.stringify(embed.data.fields)).toContain("(`server`)");
  });

  it("registers and answers /usage only when enabled", async () => {
    const names = (usageEnabled: boolean) => buildSlashCommands({ usageEnabled }).map((c) => c.name);
    expect(names(false)).not.toContain("usage");
    expect(names(true)).toContain("usage");

    const interaction = { reply: vi.fn(async () => undefined), deferReply: vi.fn() };
    const { cmdUsage } = DiscordT3Bridge.prototype as unknown as {
      cmdUsage: (i: unknown) => Promise<void>;
    };
    await cmdUsage.call({ config: { usageEnabled: false } }, interaction);
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining("USAGE_ENABLED=true") }),
    );
  });

  it("omits the language when unset so the speech engine detects it", async () => {
    const audio = { bytes: new Uint8Array([1]), mimeType: "audio/ogg", filename: "a.ogg" };
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json({ text: "hi" }));
    await new VoiceTranscriber({
      elevenlabsApiKey: "k",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }).transcribe(audio);
    expect((fetchImpl.mock.calls[0]![1]!.body as FormData).has("language_code")).toBe(false);

    const execFileImpl = vi.fn(async (_file: string, _args: string[]) => ({ stdout: "hi" }));
    await new VoiceTranscriber({ provider: "whisper", whisperPythonPath: "/py", execFileImpl }).transcribe(audio);
    expect(execFileImpl.mock.calls[0]![1][2]).toBe("");
  });

  it("reports the real cause when Whisper is not configured", async () => {
    const audio = { bytes: new Uint8Array([1]), mimeType: "audio/ogg", filename: "a.ogg" };
    await expect(new VoiceTranscriber({}).transcribe(audio)).rejects.toThrow(/WHISPER_PYTHON/);
    const fetchImpl = vi.fn(async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await expect(new VoiceTranscriber({ elevenlabsApiKey: "k", fetchImpl }).transcribe(audio)).rejects.toThrow(
      "Scribe HTTP 503",
    );
  });
});
