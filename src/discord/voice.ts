import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { VoiceTranscriptionProvider } from "../config.js";

export type VoiceTranscriptionMethod = "scribe" | "whisper";

export interface AudioAttachmentLike {
  id?: string;
  name?: string | null;
  contentType?: string | null;
  size?: number;
  url?: string;
}

export interface VoiceAudioInput {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
}

export interface VoiceTranscriptionResult {
  text: string;
  provider: VoiceTranscriptionMethod;
}

export interface VoiceLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
  info?(message: string, meta?: Record<string, unknown>): void;
}

type FetchLike = typeof fetch;
type ExecFileRunner = (
  file: string,
  args: string[],
  options: {
    timeout?: number;
    maxBuffer?: number;
    env?: NodeJS.ProcessEnv;
  },
) => Promise<{ stdout: string; stderr?: string }>;

export interface VoiceTranscriberOptions {
  provider?: VoiceTranscriptionProvider;
  elevenlabsApiKey?: string;
  language?: string;
  whisperPythonPath?: string;
  whisperScriptPath?: string;
  logger?: VoiceLogger;
  fetchImpl?: FetchLike;
  execFileImpl?: ExecFileRunner;
}

const AUDIO_EXTENSIONS = new Set([
  ".ogg",
  ".oga",
  ".opus",
  ".m4a",
  ".mp3",
  ".wav",
  ".flac",
  ".aac",
]);

const DEFAULT_WHISPER_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../scripts/transcribe.py",
);

const execFileAsync = promisify(execFile);

function getExtension(name: string | null | undefined): string {
  const base = path.basename(name ?? "");
  const idx = base.lastIndexOf(".");
  return idx >= 0 ? base.slice(idx).toLowerCase() : "";
}

export function isAudioAttachment(attachment: AudioAttachmentLike): boolean {
  const mime = (attachment.contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (mime.startsWith("audio/") || mime === "application/ogg") return true;
  return AUDIO_EXTENSIONS.has(getExtension(attachment.name));
}

/**
 * Selects attachments that should go through speech-to-text. Discord voice
 * messages carry MessageFlags.IsVoiceMessage even if their MIME is unusual.
 */
export function selectVoiceAttachments<T extends AudioAttachmentLike>(
  attachments: readonly T[],
  hasVoiceMessageFlag: boolean,
): T[] {
  if (hasVoiceMessageFlag) return [...attachments];
  return attachments.filter((attachment) => isAudioAttachment(attachment));
}

export function formatVoiceTranscriptForAgent(texts: readonly string[]): string {
  const clean = texts.map((text) => text.trim()).filter(Boolean);
  if (clean.length === 0) return "";
  if (clean.length === 1) return clean[0]!;
  return clean.map((text, index) => `[Voice note ${index + 1}]\n${text}`).join("\n\n");
}

export function formatVoiceTranscriptEcho(texts: readonly string[]): string {
  const clean = texts.map((text) => text.trim()).filter(Boolean);
  if (clean.length === 0) return "";
  const lines = clean.map((text) => `🎙️ "${text}"`);
  const joined = lines.join("\n");
  const maxLength = 1900;
  return joined.length > maxLength ? `${joined.slice(0, maxLength - 1)}…` : joined;
}

/** Returns an ISO 639-1 code, or "" to let Whisper detect the language. */
function toWhisperLanguage(language = ""): string {
  const normalized = language.trim().toLowerCase();
  const aliases: Record<string, string> = {
    spa: "es",
    eng: "en",
    por: "pt",
    fra: "fr",
    deu: "de",
    ita: "it",
  };
  if (aliases[normalized]) return aliases[normalized]!;
  return normalized.split(/[-_]/)[0] ?? "";
}

export async function transcribeWithScribe(
  input: VoiceAudioInput,
  options: {
    apiKey: string;
    language?: string;
    fetchImpl?: FetchLike;
  },
): Promise<string> {
  const fetchFn = options.fetchImpl ?? fetch;
  const bytesCopy = new Uint8Array(input.bytes.byteLength);
  bytesCopy.set(input.bytes);
  const form = new FormData();
  form.append("model_id", "scribe_v3");
  const language = options.language?.trim();
  if (language) form.append("language_code", language);
  form.append("tag_audio_events", "false");
  form.append(
    "file",
    new Blob([bytesCopy], { type: input.mimeType || "audio/ogg" }),
    input.filename || "voice-note.ogg",
  );

  const response = await fetchFn("https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false", {
    method: "POST",
    headers: { "xi-api-key": options.apiKey },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Scribe HTTP ${response.status}`);
  }
  const json = (await response.json()) as { text?: unknown };
  return String(json.text ?? "").trim();
}

export async function transcribeWithWhisper(
  input: VoiceAudioInput,
  options: {
    pythonPath?: string;
    scriptPath?: string;
    language?: string;
    execFileImpl?: ExecFileRunner;
  },
): Promise<string> {
  const pythonPath = options.pythonPath;
  if (!pythonPath) {
    throw new Error("WHISPER_PYTHON is not configured");
  }
  const scriptPath = options.scriptPath || DEFAULT_WHISPER_SCRIPT;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "t3-discord-voice-"));
  const safeName = path.basename(input.filename || "voice-note.ogg").replace(/[^a-zA-Z0-9._-]/g, "_");
  const filePath = path.join(tempDir, safeName || "voice-note.ogg");
  try {
    await fs.writeFile(filePath, input.bytes, { mode: 0o600 });
    const runner: ExecFileRunner =
      options.execFileImpl ??
      ((file, args, execOptions) => execFileAsync(file, args, execOptions));
    const { stdout } = await runner(pythonPath, [scriptPath, filePath, toWhisperLanguage(options.language)], {
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: `${path.dirname(pythonPath)}:${path.join(os.homedir(), ".local/bin")}:${process.env.PATH ?? ""}`,
      },
    });
    return String(stdout ?? "").trim();
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

export class VoiceTranscriber {
  private readonly provider: VoiceTranscriptionProvider;
  private readonly elevenlabsApiKey?: string;
  private readonly language?: string;
  private readonly whisperPythonPath?: string;
  private readonly whisperScriptPath?: string;
  private readonly logger?: VoiceLogger;
  private readonly fetchImpl?: FetchLike;
  private readonly execFileImpl?: ExecFileRunner;

  constructor(options: VoiceTranscriberOptions = {}) {
    this.provider = options.provider ?? "auto";
    this.elevenlabsApiKey = options.elevenlabsApiKey?.trim() || undefined;
    this.language = options.language?.trim() || undefined;
    this.whisperPythonPath = options.whisperPythonPath;
    this.whisperScriptPath = options.whisperScriptPath;
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl;
    this.execFileImpl = options.execFileImpl;
  }

  get enabled(): boolean {
    return this.provider !== "off";
  }

  async transcribe(input: VoiceAudioInput): Promise<VoiceTranscriptionResult> {
    if (this.provider === "off") {
      throw new Error("Voice transcription is disabled");
    }

    const runScribe = async (): Promise<VoiceTranscriptionResult> => {
      if (!this.elevenlabsApiKey) {
        throw new Error("ELEVENLABS_API_KEY is not configured");
      }
      const text = await transcribeWithScribe(input, {
        apiKey: this.elevenlabsApiKey,
        language: this.language,
        fetchImpl: this.fetchImpl,
      });
      if (!text) throw new Error("Scribe returned an empty transcript");
      return { text, provider: "scribe" };
    };

    const runWhisper = async (): Promise<VoiceTranscriptionResult> => {
      const text = await transcribeWithWhisper(input, {
        pythonPath: this.whisperPythonPath,
        scriptPath: this.whisperScriptPath,
        language: this.language,
        execFileImpl: this.execFileImpl,
      });
      if (!text) throw new Error("Whisper returned an empty transcript");
      return { text, provider: "whisper" };
    };

    if (this.provider === "scribe") return runScribe();
    if (this.provider === "whisper") return runWhisper();

    if (this.elevenlabsApiKey) {
      try {
        return await runScribe();
      } catch (err) {
        if (!this.whisperPythonPath) throw err;
        this.logger?.warn("Voice transcription via ElevenLabs failed; falling back to Whisper", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return runWhisper();
  }
}
