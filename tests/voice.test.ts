import { describe, expect, it, vi } from "vitest";
import { loadBotConfig } from "../src/config.js";
import {
  formatVoiceTranscriptEcho,
  formatVoiceTranscriptForAgent,
  isAudioAttachment,
  selectVoiceAttachments,
  transcribeWithWhisper,
  VoiceTranscriber,
} from "../src/discord/voice.js";

describe("voice note detection and formatting", () => {
  it("detects audio attachments by MIME or extension", () => {
    expect(isAudioAttachment({ name: "recording.ogg", contentType: "audio/ogg" })).toBe(true);
    expect(isAudioAttachment({ name: "note.m4a", contentType: "application/octet-stream" })).toBe(true);
    expect(isAudioAttachment({ name: "voice.opus", contentType: null })).toBe(true);
    expect(isAudioAttachment({ name: "screenshot.png", contentType: "image/png" })).toBe(false);
    expect(isAudioAttachment({ name: "clip.mp4", contentType: "video/mp4" })).toBe(false);
  });

  it("selects all attachments when Discord flags the message as a voice message", () => {
    const attachments = [
      { id: "1", name: "capture.bin", contentType: "application/octet-stream" },
      { id: "2", name: "pic.png", contentType: "image/png" },
    ];
    expect(selectVoiceAttachments(attachments, true).map((a) => a.id)).toEqual(["1", "2"]);
    expect(selectVoiceAttachments(attachments, false)).toEqual([]);
  });

  it("formats one or multiple transcripts for the agent and echoes them safely", () => {
    expect(formatVoiceTranscriptForAgent(["  Revisa el pedido  "])).toBe("Revisa el pedido");
    expect(formatVoiceTranscriptForAgent(["Uno", "Dos"])).toBe(
      "[Voice note 1]\nUno\n\n[Voice note 2]\nDos",
    );
    expect(formatVoiceTranscriptForAgent(["  ", ""])).toBe("");
    expect(formatVoiceTranscriptEcho(["Hola"])).toBe('🎙️ "Hola"');
    const longEcho = formatVoiceTranscriptEcho(["x".repeat(2500)]);
    expect(longEcho.length).toBe(1900);
    expect(longEcho.endsWith("…")).toBe(true);
  });
});

describe("VoiceTranscriber", () => {
  it("uses ElevenLabs Scribe v3 with zero retention when the key is configured", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(JSON.stringify({ text: " Revisa el pedido 1234 " }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const execFileImpl = vi.fn();
    const transcriber = new VoiceTranscriber({
      provider: "auto",
      elevenlabsApiKey: "test-key",
      language: "spa",
      fetchImpl,
      execFileImpl,
    });

    const result = await transcriber.transcribe({
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "audio/ogg",
      filename: "recording.ogg",
    });
    expect(result).toEqual({ text: "Revisa el pedido 1234", provider: "scribe" });
    expect(execFileImpl).not.toHaveBeenCalled();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false");
    expect((init.headers as Record<string, string>)["xi-api-key"]).toBe("test-key");
    const form = init.body as FormData;
    expect(form.get("model_id")).toBe("scribe_v3");
    expect(form.get("language_code")).toBe("spa");
    expect(form.get("tag_audio_events")).toBe("false");
  });

  it("falls back to local Whisper when Scribe fails in auto mode", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 503 })) as unknown as typeof fetch;
    const execFileImpl = vi.fn(async () => ({ stdout: " hola desde whisper \n" }));
    const warn = vi.fn();
    const transcriber = new VoiceTranscriber({
      provider: "auto",
      elevenlabsApiKey: "test-key",
      language: "spa",
      whisperPythonPath: "/opt/whisper/python",
      whisperScriptPath: "/opt/whisper/transcribe.py",
      fetchImpl,
      execFileImpl,
      logger: { warn },
    });

    const result = await transcriber.transcribe({
      bytes: new Uint8Array([9, 8, 7]),
      mimeType: "audio/ogg",
      filename: "recording.ogg",
    });
    expect(result).toEqual({ text: "hola desde whisper", provider: "whisper" });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("falling back to Whisper"),
      expect.objectContaining({ error: "Scribe HTTP 503" }),
    );
    expect(execFileImpl).toHaveBeenCalledTimes(1);
    const [file, args] = execFileImpl.mock.calls[0] as unknown as [string, string[]];
    expect(file).toBe("/opt/whisper/python");
    expect(args[0]).toBe("/opt/whisper/transcribe.py");
    expect(args[1]).toContain("recording.ogg");
    expect(args[2]).toBe("es");
  });

  it("uses only Whisper when configured, without calling Scribe", async () => {
    const fetchImpl = vi.fn();
    const execFileImpl = vi.fn(async () => ({ stdout: "solo local" }));
    const transcriber = new VoiceTranscriber({
      provider: "whisper",
      elevenlabsApiKey: "test-key",
      whisperPythonPath: "/opt/whisper/python",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      execFileImpl,
    });
    const result = await transcriber.transcribe({
      bytes: new Uint8Array([1]),
      mimeType: "audio/ogg",
      filename: "note.ogg",
    });
    expect(result).toEqual({ text: "solo local", provider: "whisper" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not fall back to Whisper when provider is explicitly scribe", async () => {
    const fetchImpl = vi.fn(async () => new Response("down", { status: 500 })) as unknown as typeof fetch;
    const execFileImpl = vi.fn();
    const transcriber = new VoiceTranscriber({
      provider: "scribe",
      elevenlabsApiKey: "test-key",
      fetchImpl,
      execFileImpl,
    });
    await expect(
      transcriber.transcribe({
        bytes: new Uint8Array([1]),
        mimeType: "audio/ogg",
        filename: "note.ogg",
      }),
    ).rejects.toThrow("Scribe HTTP 500");
    expect(execFileImpl).not.toHaveBeenCalled();
  });

  it("reports disabled when provider is off", async () => {
    const transcriber = new VoiceTranscriber({ provider: "off" });
    expect(transcriber.enabled).toBe(false);
    await expect(
      transcriber.transcribe({ bytes: new Uint8Array(), mimeType: "audio/ogg", filename: "x.ogg" }),
    ).rejects.toThrow("disabled");
  });

  it("cleans up the temporary audio file after Whisper runs", async () => {
    let seenPath = "";
    const stdout = await transcribeWithWhisper(
      { bytes: new Uint8Array([1, 2]), mimeType: "audio/ogg", filename: "../evil name.ogg" },
      {
        pythonPath: "/opt/python",
        scriptPath: "/opt/script.py",
        language: "spa",
        execFileImpl: async (_file, args) => {
          seenPath = args[1]!;
          return { stdout: "ok" };
        },
      },
    );
    expect(stdout).toBe("ok");
    expect(seenPath).toContain("evil_name.ogg");
  });
});

describe("voice config", () => {
  it("defaults to auto provider, language detection, and no local Whisper", () => {
    const config = loadBotConfig({
      DISCORD_TOKEN: "x".repeat(24),
      DISCORD_CLIENT_ID: "123456789012345678",
      DISCORD_GUILD_ID: "123456789012345678",
      DISCORD_ALLOWED_USER_IDS: "123456789012345678",
    });
    expect(config.voiceTranscribeProvider).toBe("auto");
    expect(config.voiceTranscribeLanguage).toBeUndefined();
    expect(config.elevenlabsApiKey).toBeUndefined();
    expect(config.whisperPythonPath).toBeUndefined();
  });

  it("reads provider, language, key, and Whisper override from env", () => {
    const config = loadBotConfig({
      DISCORD_TOKEN: "x".repeat(24),
      DISCORD_CLIENT_ID: "123456789012345678",
      DISCORD_GUILD_ID: "123456789012345678",
      DISCORD_ALLOWED_USER_IDS: "123456789012345678",
      VOICE_TRANSCRIBE_PROVIDER: "whisper",
      ELEVENLABS_API_KEY: "secret",
      VOICE_TRANSCRIBE_LANGUAGE: "eng",
      WHISPER_PYTHON: "~/custom/python",
    });
    expect(config.voiceTranscribeProvider).toBe("whisper");
    expect(config.elevenlabsApiKey).toBe("secret");
    expect(config.voiceTranscribeLanguage).toBe("eng");
    expect(config.whisperPythonPath?.endsWith("/custom/python")).toBe(true);
  });
});
