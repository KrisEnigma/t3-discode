export const DEFAULT_PENDING_THREAD_TITLE = "New thread";
export const DEFAULT_FALLBACK_THREAD_TITLE = "T3 Code Session";

export function isPlaceholderThreadTitle(title: string | undefined | null): boolean {
  const normalized = (title ?? "").trim().toLowerCase();
  return (
    normalized.length === 0 ||
    normalized === DEFAULT_PENDING_THREAD_TITLE.toLowerCase() ||
    normalized === "nuevo hilo"
  );
}

/**
 * Picks a concise, human-readable fallback title from the user's first prompt
 * when T3 Code's async title generation fails and leaves the thread as "New thread".
 */
export function deriveFallbackThreadTitle(prompt: string, maxLen = 60): string {
  const withoutSystemBlocks = prompt
    .replace(/\[Discord attachments saved locally[^\]]*\]/gi, " ")
    .replace(/\[Referenced T3 Code threads[^\]]*\]/gi, " ")
    .replace(/\[Voice note(?: \d+)?\][^\n]*/gi, " ");

  const lines = withoutSystemBlocks
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s>#*\-•]+/, "").trim())
    .filter((line) => line.length > 0);
  let text = (lines[0] ?? "").trim();

  text = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/<@!?\d+>/g, " ")
    .replace(/[`*_~]/g, "")
    .replace(/^\/[a-zA-Z0-9_-]+\s+/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!text) return "";

  const sentenceEnd = text.search(/[.!?](?:\s|$)/);
  if (sentenceEnd >= 0 && sentenceEnd + 1 <= maxLen) {
    text = text.slice(0, sentenceEnd + 1).trim();
  }

  if (text.length > maxLen) {
    const sliced = text.slice(0, maxLen).trimEnd();
    const lastSpace = sliced.lastIndexOf(" ");
    let cut = lastSpace >= Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
    cut = cut.replace(/[.,;:!?]+$/, "");
    const trailingConnector = /\s+(?:y|e|o|u|de|del|la|el|los|las|un|una|unos|unas|para|por|en|con|sin|que|a|al)$/i;
    while (trailingConnector.test(cut)) {
      cut = cut.replace(trailingConnector, "");
    }
    text = `${cut}…`;
  }

  return text.charAt(0).toUpperCase() + text.slice(1);
}
