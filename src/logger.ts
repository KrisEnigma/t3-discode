export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /(token|secret|password|authorization)["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{8,}/gi,
];

export function redactSensitive(input: string): string {
  let out = input;
  for (const pattern of SENSITIVE_PATTERNS) {
    out = out.replace(pattern, "[REDACTED]");
  }
  return out;
}

export class Logger {
  private readonly minRank: number;

  constructor(level: LogLevel = "info") {
    this.minRank = LEVEL_RANK[level] ?? LEVEL_RANK.info;
  }

  private emit(level: LogLevel, msg: string, meta?: Record<string, unknown>): void {
    if (LEVEL_RANK[level] < this.minRank) return;
    const ts = new Date().toISOString();
    const safeMsg = redactSensitive(msg);
    const suffix = meta ? ` ${redactSensitive(JSON.stringify(meta))}` : "";
    const line = `[${ts}] [${level.toUpperCase()}] ${safeMsg}${suffix}`;
    if (level === "error") {
      console.error(line);
    } else if (level === "warn") {
      console.warn(line);
    } else {
      console.log(line);
    }
  }

  debug(msg: string, meta?: Record<string, unknown>): void {
    this.emit("debug", msg, meta);
  }
  info(msg: string, meta?: Record<string, unknown>): void {
    this.emit("info", msg, meta);
  }
  warn(msg: string, meta?: Record<string, unknown>): void {
    this.emit("warn", msg, meta);
  }
  error(msg: string, meta?: Record<string, unknown>): void {
    this.emit("error", msg, meta);
  }
}
