export interface AccessPolicy {
  discordGuildId: string;
  allowedUserIds: ReadonlySet<string>;
}

export interface AccessCheckResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Enforces strict single-guild + explicit-user-allowlist authorization.
 * Rejects DMs, unauthorized guilds, and unauthorized users.
 */
export function checkDiscordAccess(
  policy: AccessPolicy,
  guildId: string | null | undefined,
  userId: string | null | undefined,
): AccessCheckResult {
  if (!guildId || guildId !== policy.discordGuildId) {
    return { allowed: false, reason: "Unauthorized server or DM" };
  }
  if (!userId || !policy.allowedUserIds.has(userId)) {
    return { allowed: false, reason: "Unauthorized user" };
  }
  return { allowed: true };
}

/**
 * Formats an error for display in Discord without leaking MCP URLs, tokens, or stack traces.
 */
export function sanitizeErrorForDiscord(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/https?:\/\/[^\s]+/gi, "[endpoint]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "[redacted]")
    .slice(0, 400);
}
