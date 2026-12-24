import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";

const execFileAsync = promisify(execFile);

export interface HtmlRenderSpec {
  title: string;
  height: number;
  width?: number;
  html?: string;
  filePath?: string;
  attachmentId?: string;
}

const DEFAULT_WIDTH = 760;
const MIN_HEIGHT = 160;
const MAX_HEIGHT = 2200;
const MAX_LOCAL_HTML_BYTES = 2 * 1024 * 1024;
const RENDER_TIMEOUT_MS = 15_000;

/**
 * T3 Code dark-theme CSS variables + base stylesheet matching `html_render` docs.
 * Injected before page styles so inline/custom page CSS always takes precedence.
 */
const T3_BASE_STYLESHEET = `<style data-t3-discord-base>
:root {
  color-scheme: dark;
  --background: #0a0a0a;
  --foreground: #f5f5f5;
  --muted: #111111;
  --muted-foreground: #818181;
  --card: #111111;
  --card-foreground: #f5f5f5;
  --popover: #111111;
  --popover-foreground: #f5f5f5;
  --secondary: #18181b;
  --secondary-foreground: #f5f5f5;
  --border: #222226;
  --input: #1e1e1e;
  --ring: #346bf1;
  --primary: #346bf1;
  --primary-foreground: #ffffff;
  --accent: #346bf1;
  --accent-foreground: #ffffff;
  --accent-surface: #141414;
  --accent-surface-foreground: #f5f5f5;
  --destructive: #fb414a;
  --destructive-foreground: #ff6467;
  --destructive-surface: #301214;
  --warning: #fe9a00;
  --warning-foreground: #ffb900;
  --warning-surface: #312108;
  --success: #10b981;
  --success-foreground: #34d399;
  --info: #3b82f6;
  --info-foreground: #60a5fa;
  --code-background: #111111;
  --code-foreground: #f5f5f5;
  --chart-1: #346bf1;
  --chart-2: #2dd4bf;
  --chart-3: #fbbf24;
  --chart-4: #c084fc;
  --chart-5: #fb7185;
  --chart-6: #a3e635;
  --radius: 0.625rem;
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --font-mono: "SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--background);
  color: var(--foreground);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
}
body { padding: 16px; }
/* Graceful fallback for common KPI layout classes if head CSS was clipped by provider trace truncation */
.wrap { display: flex; flex-direction: column; gap: 16px; }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
.kpi { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 14px; }
.kpi-label { font-size: 11px; color: var(--muted-foreground); }
.kpi-val { font-size: 20px; font-weight: 700; margin-top: 2px; }
.kpi-sub { font-size: 11px; color: var(--muted-foreground); margin-top: 2px; }
</style>`;

export function isHtmlRenderToolName(name?: string): boolean {
  if (!name) return false;
  return /(?:^|[._])html_render$/i.test(name.trim());
}

export function isHtmlPreviewToolName(name?: string): boolean {
  if (!name) return false;
  return /(?:^|[._])html_preview$/i.test(name.trim());
}

export function looksLikeTruncatedHtmlRenderTrace(item: {
  type?: string;
  kind?: string;
  role?: string;
  textTruncated?: boolean;
  text?: string;
  content?: string;
  title?: string;
}): boolean {
  if (!item.textTruncated) return false;
  const kind = String(item.type ?? item.kind ?? item.role ?? "").toLowerCase();
  if (kind !== "dynamic_tool" && kind !== "tool_call" && kind !== "mcp_tool_call") {
    return false;
  }
  const raw =
    typeof item.text === "string"
      ? item.text
      : typeof item.content === "string"
        ? item.content
        : "";
  const title = typeof item.title === "string" ? item.title : "";
  return /html_render/i.test(title) || /"toolName"\s*:\s*"[^"]*html_render"/i.test(raw);
}

function tryParseJson(raw: unknown): Record<string, unknown> | undefined {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function extractHtmlRenderSpec(text: string, fallbackTitle?: string): HtmlRenderSpec | undefined {
  const parsed = tryParseJson(text);
  if (!parsed) {
    // Partial / truncated JSON fallback: still pull title so we can show a clean placeholder/fallback
    const titleMatch = text.match(/"title"\s*:\s*"([^"\\]{1,200})"/);
    const heightMatch = text.match(/"height"\s*:\s*(\d+)/);
    const attMatch = text.match(/"attachmentId"\s*:\s*"([^"\\]{4,240})"/);
    if (titleMatch || attMatch || /html_render/i.test(text)) {
      return {
        title: titleMatch?.[1]?.trim() || fallbackTitle?.trim() || "HTML Artifact",
        height: heightMatch ? Number(heightMatch[1]) : 560,
        attachmentId: attMatch?.[1],
      };
    }
    return undefined;
  }

  const input = tryParseJson(parsed.input);
  const output = tryParseJson(parsed.output);
  const htmlRenderOut = tryParseJson(output?.htmlRender);

  const title =
    (typeof htmlRenderOut?.title === "string" && htmlRenderOut.title.trim()) ||
    (typeof input?.title === "string" && input.title.trim()) ||
    fallbackTitle?.trim() ||
    "HTML Artifact";

  // Prefer responsive height measured at 728px desktop width when T3 Code reports `heights`
  let height =
    (typeof htmlRenderOut?.height === "number" && htmlRenderOut.height) ||
    (typeof input?.height === "number" && input.height) ||
    560;
  if (Array.isArray(htmlRenderOut?.heights)) {
    const desktopPair = (htmlRenderOut.heights as unknown[]).find(
      (entry): entry is [number, number] =>
        Array.isArray(entry) &&
        entry.length >= 2 &&
        typeof entry[0] === "number" &&
        typeof entry[1] === "number" &&
        entry[0] === 728,
    );
    if (desktopPair && desktopPair[1] > 0) {
      height = desktopPair[1];
    }
  }

  const html =
    typeof input?.html === "string" && input.html.trim().length > 0 ? input.html : undefined;
  const filePath =
    typeof input?.path === "string" && input.path.trim().length > 0
      ? input.path.trim()
      : undefined;
  const attachmentId =
    typeof htmlRenderOut?.attachmentId === "string" && htmlRenderOut.attachmentId.trim().length > 0
      ? htmlRenderOut.attachmentId.trim()
      : undefined;

  return {
    title,
    height,
    width: DEFAULT_WIDTH,
    html,
    filePath,
    attachmentId,
  };
}

/**
 * Detects whether an HTML artifact includes interactive UI controls (buttons, inputs,
 * selects, or event listeners) so Discord can attach the standalone `.html` file
 * alongside the PNG snapshot for offline/browser interaction without T3 Code.
 */
export function isInteractiveHtmlArtifact(rawHtml: string): boolean {
  // Ignore T3 Code's own iframe bridge script when checking interactivity
  const withoutT3Bridge = rawHtml.replace(
    /<script>\s*"use strict";\(\(\)=>\{var S="ui\/notifications\/host-context-changed"[\s\S]*?<\/script>/i,
    "",
  );
  return /<(?:button|input|select|textarea)\b|addEventListener\s*\(|on(?:click|input|change)\s*=/i.test(
    withoutT3Bridge,
  );
}

/**
 * Repairs provider-truncated `<head>`/`<style>` blocks, forces dark theme even when
 * T3 Code's saved HTML includes `@media (prefers-color-scheme: light)`, and injects
 * T3 Code's dark-theme CSS variables + base sheet so headless Chromium renders faithfully.
 */
export function prepareHtmlForRender(rawHtml: string): string {
  let html = rawHtml.trim();

  // T3 Code's saved HTML attachments embed `@media (prefers-color-scheme: light){:root{...}}`
  // inside `<style id="t3-theme">`. Strip that light-mode override so headless Chromium
  // (which defaults to light color scheme) always renders in T3 Code's dark theme.
  html = html.replace(
    /@media\s*\(\s*prefers-color-scheme\s*:\s*light\s*\)\s*\{(?:\s*:root\s*\{[^}]*\}\s*)\}/gi,
    "",
  );

  // Antigravity native traces sometimes clip the leading bytes of large inline HTML inputs
  if (/^\[Earlier output truncated\]/i.test(html)) {
    html = html.replace(/^\[Earlier output truncated\]\s*/i, "");
    const closeStyleIdx = html.search(/<\/style>/i);
    if (closeStyleIdx !== -1 && !/<style\b/i.test(html.slice(0, closeStyleIdx))) {
      // Drop any partial CSS declaration fragment before the first closing brace
      const firstBrace = html.indexOf("}");
      const cssTail =
        firstBrace !== -1 && firstBrace < closeStyleIdx ? html.slice(firstBrace + 1) : html;
      html = `<!doctype html><html><head><meta charset="utf-8"><style>\n${cssTail}`;
    } else if (!/<html\b/i.test(html) && !/<head\b/i.test(html) && /<body\b/i.test(html)) {
      html = `<!doctype html><html><head><meta charset="utf-8"></head>${html}`;
    }
  }

  // If T3 Code's own `<style id="t3-theme">` is already present, don't inject duplicate base CSS
  if (/<style\b[^>]*id=["']t3-theme["']/i.test(html)) {
    return html;
  }

  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${T3_BASE_STYLESHEET}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head><meta charset="utf-8">${T3_BASE_STYLESHEET}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${T3_BASE_STYLESHEET}</head><body>${html}</body></html>`;
}

export async function resolveHtmlArtifactContent(
  spec: HtmlRenderSpec,
  opts: { isLocal: boolean; t3UserdataDir?: string },
): Promise<string | undefined> {
  // 1. Local T3 userdata attachment (full untruncated HTML saved by T3 Code)
  if (opts.isLocal && spec.attachmentId) {
    const safeId = path.basename(spec.attachmentId).replace(/[^a-zA-Z0-9._-]/g, "");
    if (safeId) {
      const baseDir = opts.t3UserdataDir ?? path.join(os.homedir(), ".t3", "userdata");
      const candidates = [
        path.join(baseDir, "attachments", `${safeId}.html`),
        path.join(baseDir, "attachments", safeId),
      ];
      for (const candidate of candidates) {
        try {
          const stat = await fs.stat(candidate);
          if (stat.isFile() && stat.size > 0 && stat.size <= MAX_LOCAL_HTML_BYTES) {
            return await fs.readFile(candidate, "utf8");
          }
        } catch {
          // Try next source
        }
      }
    }
  }

  // 2. Local file path (when agent called `html_render({ path: "..." })` on this machine)
  if (opts.isLocal && spec.filePath) {
    try {
      const stat = await fs.stat(spec.filePath);
      if (stat.isFile() && stat.size > 0 && stat.size <= MAX_LOCAL_HTML_BYTES) {
        return await fs.readFile(spec.filePath, "utf8");
      }
    } catch {
      // Fall through to inline HTML
    }
  }

  // 3. Inline HTML from hydrated `html_render` item (works across remote machines too!)
  if (spec.html && spec.html.trim().length > 0) {
    return spec.html;
  }

  return undefined;
}

let cachedChromeBinary: string | null | undefined;

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return false;
    await fs.access(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function findChromeBinary(explicitPath?: string): Promise<string | undefined> {
  const override = explicitPath?.trim() || process.env.CHROME_PATH?.trim();
  if (override && (await isExecutableFile(override))) {
    return override;
  }
  if (cachedChromeBinary !== undefined) {
    return cachedChromeBinary ?? undefined;
  }

  const candidates: string[] = [];

  // Search Playwright browser caches (preferring newest revision)
  const pwCacheDirs = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), ".cache", "ms-playwright"),
    "/ms-playwright",
  ].filter((d): d is string => Boolean(d));

  for (const cacheDir of pwCacheDirs) {
    try {
      const entries = await fs.readdir(cacheDir);
      const chromes = entries
        .filter((e) => /^chromium(?:_headless_shell)?-\d+$/.test(e))
        .sort((a, b) => {
          const revA = Number(a.split("-").pop() ?? 0);
          const revB = Number(b.split("-").pop() ?? 0);
          return revB - revA;
        });
      for (const dir of chromes) {
        const fullDir = path.join(cacheDir, dir);
        candidates.push(
          path.join(fullDir, "chrome-linux-arm64", "chrome"),
          path.join(fullDir, "chrome-linux64", "chrome"),
          path.join(fullDir, "chrome-linux", "chrome"),
          path.join(fullDir, "chrome-linux-arm64", "headless_shell"),
          path.join(fullDir, "chrome-linux64", "headless_shell"),
          path.join(fullDir, "chrome-linux", "headless_shell"),
        );
      }
    } catch {
      // Cache dir doesn't exist
    }
  }

  candidates.push(
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  );

  for (const candidate of candidates) {
    if (await isExecutableFile(candidate)) {
      cachedChromeBinary = candidate;
      return candidate;
    }
  }

  cachedChromeBinary = null;
  return undefined;
}

// Serialize headless browser launches to keep peak memory bounded on small hosts
let renderQueue: Promise<unknown> = Promise.resolve();

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let crcTable: Uint32Array | undefined;

function crc32(buf: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (crcTable[(crc ^ buf[i]) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

interface DecodedPng {
  width: number;
  height: number;
  channels: number;
  rows: Buffer[];
}

function decodePng(png: Buffer): DecodedPng | undefined {
  if (png.length < 8 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) return undefined;
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Buffer[] = [];
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("latin1", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data.readUInt8(8);
      colorType = data.readUInt8(9);
      interlace = data.readUInt8(12);
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!width || !height || bitDepth !== 8 || !channels || interlace !== 0) return undefined;

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return undefined;

  const rows: Buffer[] = [];
  let pos = 0;
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw.readUInt8(pos);
    pos += 1;
    const line = Buffer.from(raw.subarray(pos, pos + stride));
    pos += stride;
    if (filter === 1) {
      for (let x = channels; x < stride; x++) line[x] = (line[x]! + line[x - channels]!) & 0xff;
    } else if (filter === 2) {
      for (let x = 0; x < stride; x++) line[x] = (line[x]! + prev[x]!) & 0xff;
    } else if (filter === 3) {
      for (let x = 0; x < stride; x++) {
        const a = x >= channels ? line[x - channels]! : 0;
        line[x] = (line[x]! + ((a + prev[x]!) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let x = 0; x < stride; x++) {
        const a = x >= channels ? line[x - channels]! : 0;
        const b = prev[x]!;
        const c = x >= channels ? prev[x - channels]! : 0;
        line[x] = (line[x]! + paeth(a, b, c)) & 0xff;
      }
    }
    rows.push(line);
    prev = line;
  }
  return { width, height, channels, rows };
}

function encodePng(decoded: DecodedPng): Buffer {
  const { width, height, channels, rows } = decoded;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rows[y]!.copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8);
  ihdr.writeUInt8(channels === 4 ? 6 : 2, 9);
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4, 8), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Headless Chromium always screenshots the full requested viewport height, but a page's real
 * content is usually shorter (T3's measured height is measured with T3's own chrome). Trim the
 * dead background band below the content so Discord never shows a black gap under the artifact.
 */
export function trimPngToContent(png: Buffer): Buffer {
  const decoded = decodePng(png);
  if (!decoded) return png;
  const { width, height, channels, rows } = decoded;
  const stride = width * channels;
  const background = rows[0]!.subarray(0, channels);
  const differs = (row: Buffer): boolean => {
    for (let x = 0; x < stride; x += channels) {
      if (
        Math.abs(row[x]! - background[0]!) > 6 ||
        Math.abs(row[x + 1]! - background[1]!) > 6 ||
        Math.abs(row[x + 2]! - background[2]!) > 6
      ) {
        return true;
      }
    }
    return false;
  };

  let firstContent = -1;
  let lastContent = -1;
  for (let y = 0; y < height; y++) {
    if (differs(rows[y]!)) {
      if (firstContent === -1) firstContent = y;
      lastContent = y;
    }
  }
  if (firstContent === -1 || lastContent === -1) return png;

  // Keep the same breathing room above the content as below it (the html gutter).
  const padded = lastContent + firstContent + 1;
  const cropped = Math.min(height, Math.max(1, padded));
  if (cropped >= height - 2) return png;

  return encodePng({
    width,
    height: cropped,
    channels,
    rows: rows.slice(0, cropped),
  });
}

export async function renderHtmlToPng(
  rawHtml: string,
  opts?: {
    width?: number;
    height?: number;
    chromePath?: string;
    timeoutMs?: number;
  },
): Promise<Buffer> {
  const chrome = await findChromeBinary(opts?.chromePath);
  if (!chrome) {
    throw new Error("No Chromium/Chrome binary found for HTML rendering");
  }

  const width = Math.min(Math.max(Math.round(opts?.width ?? DEFAULT_WIDTH), 320), 1600);
  const height = Math.min(Math.max(Math.round((opts?.height ?? 560) + 40), MIN_HEIGHT), MAX_HEIGHT);
  const timeoutMs = opts?.timeoutMs ?? RENDER_TIMEOUT_MS;
  const preparedHtml = prepareHtmlForRender(rawHtml);

  const run = async (): Promise<Buffer> => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "t3-html-render-"));
    const htmlFile = path.join(tmpDir, "page.html");
    const pngFile = path.join(tmpDir, "out.png");
    try {
      await fs.writeFile(htmlFile, preparedHtml, "utf8");
      const isHeadlessShell = path.basename(chrome).includes("headless_shell");
      const args = [
        isHeadlessShell ? "--headless" : "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--disable-extensions",
        "--no-first-run",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--hide-scrollbars",
        "--force-dark-mode",
        "--force-device-scale-factor=2",
        `--window-size=${width},${height}`,
        "--virtual-time-budget=3000",
        `--screenshot=${pngFile}`,
        pathToFileURL(htmlFile).href,
      ];
      // Chrome occasionally hangs, or exits without writing the screenshot, most often on
      // a cold start. Retry once with a fresh profile, and accept a screenshot that was
      // written before a hang.
      let buf: Buffer | undefined;
      for (let attempt = 1; !buf; attempt++) {
        const profileArg = `--user-data-dir=${path.join(tmpDir, `profile-${attempt}`)}`;
        let runError: unknown;
        try {
          await execFileAsync(chrome, [profileArg, ...args], {
            timeout: timeoutMs,
            killSignal: "SIGKILL",
            maxBuffer: 4 * 1024 * 1024,
            // Without a desktop session, Chrome can wait a long time for D-Bus.
            env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: "disabled:" },
          });
        } catch (err) {
          runError = err;
        }
        try {
          buf = await fs.readFile(pngFile);
        } catch (err) {
          if (attempt >= 2) throw runError ?? err;
        }
      }
      if (buf.length === 0) {
        throw new Error("Chromium produced an empty PNG screenshot");
      }
      return trimPngToContent(buf);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  const task = renderQueue.catch(() => undefined).then(run);
  renderQueue = task;
  return task;
}

export function slugifyArtifactFilename(title: string, ext = "png"): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "artifact"}.${ext}`;
}

export function buildHtmlArtifactCaption(params: {
  title: string;
  t3WebUrl?: string;
  t3ThreadId: string;
  environmentId?: string;
}): string {
  const safeTitle = params.title.replace(/\*/g, "\\*");
  const webLink = buildT3WebThreadUrl(params.t3WebUrl, params.t3ThreadId, params.environmentId);
  if (webLink) {
    return `📊 **${safeTitle}** · [Open in T3 Code](<${webLink}>)`;
  }
  return `📊 **${safeTitle}**`;
}

export function buildHtmlArtifactFallbackMessage(params: {
  title: string;
  environmentLabel?: string;
  t3WebUrl?: string;
  t3ThreadId: string;
  environmentId?: string;
  reason?: string;
}): string {
  const safeTitle = params.title.replace(/\*/g, "\\*");
  const envLabel = params.environmentLabel ?? (params.environmentId ? "remote" : "local");
  const webLink = buildT3WebThreadUrl(params.t3WebUrl, params.t3ThreadId, params.environmentId);
  const deepLink = params.environmentId
    ? `t3-thread://v2/${params.environmentId}/${params.t3ThreadId}`
    : `t3-thread://v2/local/${params.t3ThreadId}`;
  if (webLink) {
    return (
      `📊 **${safeTitle}** · [Open in T3 Code](<${webLink}>)\n` +
      `-# Interactive HTML artifact on \`${envLabel}\`${params.reason ? ` (${params.reason})` : ""}`
    );
  }
  return (
    `📊 **${safeTitle}**\n` +
    `-# Interactive HTML artifact on \`${envLabel}\` — view in T3 Code (\`${deepLink}\`)`
  );
}

export function buildT3WebThreadUrl(
  t3WebUrl: string | undefined,
  t3ThreadId: string,
  environmentId?: string,
): string | undefined {
  if (!t3WebUrl) return undefined;
  const base = t3WebUrl.replace(/\/+$/, "");
  const encodedThread = encodeURIComponent(t3ThreadId);
  return environmentId
    ? `${base}/threads/${encodeURIComponent(environmentId)}/${encodedThread}`
    : `${base}/threads/${encodedThread}`;
}
