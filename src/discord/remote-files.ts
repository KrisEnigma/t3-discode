import { execFile } from "node:child_process";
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

/** Arguments for `ssh` that read `filePath` on the last hop. */
export function buildRemoteReadArgs(hops: readonly string[], filePath: string): string[] {
  let command = readCommand(filePath);
  for (let i = hops.length - 1; i > 0; i--) {
    command = `ssh ${SSH_OPTIONS.join(" ")} ${hops[i]} ${shellQuote(command)}`;
  }
  return [...SSH_OPTIONS, hops[0]!, command];
}

export async function readRemoteFile(hops: readonly string[], filePath: string): Promise<Buffer> {
  const { stdout } = await execFileAsync("ssh", buildRemoteReadArgs(hops, filePath), {
    timeout: 60_000,
    maxBuffer: Math.ceil(MAX_BYTES / 3) * 4 + 1024 * 1024,
  });
  return Buffer.from(stdout, "base64");
}
