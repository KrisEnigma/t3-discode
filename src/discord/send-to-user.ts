import type { T3ThreadMessageItem } from "../mcp/client.js";

const TOOL_RE = /^\s*\{\s*"toolName"\s*:\s*"[^"]*send_to_user"/;
const MESSAGE_RE = /"message"\s*:\s*"((?:[^"\\]|\\.)*)("?)/;

/**
 * The Markdown of a finished `send_to_user` call. T3 Code shows it to the user as a message,
 * although the thread lists it as a tool call. `cut` is set when the item text ends mid-message.
 */
export function extractSentToUser(
  item: T3ThreadMessageItem,
): { text: string; cut: boolean } | undefined {
  const kind = String(item.type ?? item.kind ?? item.role ?? "").toLowerCase();
  if (kind !== "dynamic_tool" && kind !== "tool_call" && kind !== "mcp_tool_call") return undefined;
  if (String(item.status ?? "").toLowerCase() !== "completed") return undefined;
  const raw = item.text ?? item.content;
  if (typeof raw !== "string" || !TOOL_RE.test(raw)) return undefined;

  // The input comes first, so the message is often whole even when the item is truncated.
  const match = MESSAGE_RE.exec(raw);
  if (!match) return item.textTruncated ? { text: "", cut: true } : undefined;
  try {
    const text = (JSON.parse(`"${match[1]!.replace(/\\u[0-9a-fA-F]{0,3}$/, "")}"`) as string).trim();
    const cut = match[2] === "";
    return text || cut ? { text, cut } : undefined;
  } catch {
    return undefined;
  }
}
