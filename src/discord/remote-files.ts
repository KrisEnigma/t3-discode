import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Discord's attachment limit; larger remote files are not transferred. */
const MAX_BYTES = 24 * 1024 * 1024;
const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8"];
const HOST_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@-]*$/;

/** Environment label or id (lowercased) to the SSH hops that reach that machine. */
export type RemoteFileHosts = ReadonlyMap<string, readonly string[]>;

/** Parses `REMOTE_FILE_SSH`, e.g. `laptop=laptop;desktop=gateway>desktop`. */
export function parseRemoteFileHosts(value: string | undefined): RemoteFileHosts {
  const hosts = new Map<string, string[]>();
  for (const entry of (value ?? "").split(";")) {
    if (!entry.trim()) continue;
    const [name, chain] = entry.split("=");
    const hops = (chain ?? "").split(">").map((hop) => hop.trim());
    if (!name?.trim() || !hops.every((hop) => HOST_RE.test(hop))) {
      throw new Error(`REMOTE_FILE_SSH: invalid entry "${entry.trim()}"`);
    }
    hosts.set(name.trim().toLowerCase(), hops);
  }
  return hosts;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Command that prints the file as base64, or fails if it is too large. */
function readCommand(filePath: string): string {
  if (/^[A-Za-z]:[\\/]/.test(filePath)) {
    const script = [
      "$ErrorActionPreference='Stop'",
      "$ProgressPreference='SilentlyContinue'",
      `$p='${filePath.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`,
      `if((Get-Item -LiteralPath $p).Length -gt ${MAX_BYTES}){exit 3}`,
      "[Convert]::ToBase64String([IO.File]::ReadAllBytes($p))",
    ].join(";");
    // Encoded so that no shell along the way can reinterpret the path.
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    return `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
  }
  const quoted = shellQuote(filePath);
  return `test "$(wc -c < ${quoted})" -le ${MAX_BYTES} && base64 < ${quoted}`;
}

/** Arguments for `ssh` that run `command` on the last hop. */
function buildSshArgs(hops: readonly string[], command: string): string[] {
  for (let i = hops.length - 1; i > 0; i--) {
    command = `ssh ${SSH_OPTIONS.join(" ")} ${hops[i]} ${shellQuote(command)}`;
  }
  return [...SSH_OPTIONS, hops[0]!, command];
}

/** Arguments for `ssh` that read `filePath` on the last hop. */
export function buildRemoteReadArgs(hops: readonly string[], filePath: string): string[] {
  return buildSshArgs(hops, readCommand(filePath));
}

/** Commands that save stdin to a private file in the home folder and print its path. */
export function buildSecretWriteCommands(fileName: string): { posix: string; windows: string } {
  if (!/^[A-Za-z0-9._-]+$/.test(fileName)) throw new Error("Unsafe secret file name");
  const posix = `umask 077; d="$HOME/.t3-discode/secrets"; mkdir -p "$d" && chmod 700 "$d" && cat > "$d/${fileName}" && printf %s "$d/${fileName}"`;
  const script = [
    "$ErrorActionPreference='Stop'",
    "$ProgressPreference='SilentlyContinue'",
    "$d=Join-Path $env:USERPROFILE '.t3-discode\\secrets'",
    "New-Item -ItemType Directory -Force -Path $d | Out-Null",
    `$p=Join-Path $d '${fileName}'`,
    "$i=New-Object IO.StreamReader([Console]::OpenStandardInput(),(New-Object Text.UTF8Encoding $false))",
    "[IO.File]::WriteAllText($p,$i.ReadToEnd())",
    "[Console]::Out.Write($p)",
  ].join(";");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return {
    // Through `sh -c`, so a Windows shell fails cleanly instead of half-running it.
    posix: `sh -c ${shellQuote(posix)}`,
    windows: `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`,
  };
}

function runSshWithInput(args: string[], input: string | Uint8Array, timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", args, { stdio: ["pipe", "pipe", "ignore"], timeout });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.stdin.on("error", () => undefined);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 && out.trim()) resolve(out.trim());
      else reject(new Error(`ssh exited with code ${code}`));
    });
    child.stdin.end(input);
  });
}

/** Saves a secret on a linked machine and returns its path there. The value only travels on stdin. */
export async function writeRemoteSecret(
  hops: readonly string[],
  fileName: string,
  value: string,
): Promise<string> {
  const commands = buildSecretWriteCommands(fileName);
  try {
    return await runSshWithInput(buildSshArgs(hops, commands.posix), value);
  } catch {
    return runSshWithInput(buildSshArgs(hops, commands.windows), value);
  }
}

/** Commands used to save an upload in a private folder on the last hop. */
export function buildUploadWriteCommands(fileName: string): {
  probe: string;
  posix: string;
  windows: string;
} {
  if (!/^[A-Za-z0-9._-]+$/.test(fileName)) throw new Error("Unsafe upload file name");
  const dir = `umask 077; d="$HOME/.t3-discode/uploads"; mkdir -p "$d"`;
  // Through `sh -c`, so a Windows shell fails cleanly instead of half-running it.
  const probe = `sh -c ${shellQuote(`${dir} && echo ok`)}`;
  const posix = `sh -c ${shellQuote(`${dir} && base64 -d > "$d/${fileName}" && printf %s "$d/${fileName}"`)}`;
  const script = [
    "$ErrorActionPreference='Stop'",
    "$ProgressPreference='SilentlyContinue'",
    "$d=Join-Path $env:USERPROFILE '.t3-discode\\uploads'",
    "New-Item -ItemType Directory -Force -Path $d | Out-Null",
    `[Console]::Out.Write((Join-Path $d '${fileName}'))`,
  ].join(";");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return { probe, posix, windows: `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}` };
}

/** Command for the hop before a Windows target: stage stdin in a temp file, then `scp` it on. */
export function buildStagedCopyCommand(target: string, fileName: string): string {
  const destination = `${target}:.t3-discode/uploads/${fileName}`;
  return `t=$(mktemp) || exit 1; cat > "$t" && scp -q ${SSH_OPTIONS.join(" ")} "$t" ${shellQuote(destination)} && echo ok; r=$?; rm -f "$t"; exit $r`;
}

/** `scp` to a Windows machine that is a single hop away. */
async function scpUpload(host: string, fileName: string, bytes: Uint8Array): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "t3-discode-"));
  try {
    const local = join(dir, fileName);
    await writeFile(local, bytes, { mode: 0o600 });
    await execFileAsync("scp", ["-q", ...SSH_OPTIONS, local, `${host}:.t3-discode/uploads/${fileName}`], {
      timeout: 120_000,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Copies a file to a linked machine and returns its path there.
 *
 * Windows OpenSSH truncates or stalls on large stdin, so files for Windows are
 * never piped into it: they travel by `scp`.
 */
export async function writeRemoteUpload(
  hops: readonly string[],
  fileName: string,
  bytes: Uint8Array,
): Promise<string> {
  const commands = buildUploadWriteCommands(fileName);
  const isPosix = await runSshWithInput(buildSshArgs(hops, commands.probe), "").then(
    () => true,
    () => false,
  );
  if (isPosix) {
    const input = Buffer.from(bytes).toString("base64");
    return runSshWithInput(buildSshArgs(hops, commands.posix), input, 120_000);
  }

  const path = await runSshWithInput(buildSshArgs(hops, commands.windows), "");
  const target = hops.at(-1)!;
  if (hops.length === 1) {
    await scpUpload(target, fileName, bytes);
  } else {
    const command = buildStagedCopyCommand(target, fileName);
    await runSshWithInput(buildSshArgs(hops.slice(0, -1), command), bytes, 120_000);
  }
  return path;
}

export async function readRemoteFile(hops: readonly string[], filePath: string): Promise<Buffer> {
  const { stdout } = await execFileAsync("ssh", buildRemoteReadArgs(hops, filePath), {
    timeout: 60_000,
    maxBuffer: Math.ceil(MAX_BYTES / 3) * 4 + 1024 * 1024,
  });
  return Buffer.from(stdout, "base64");
}
