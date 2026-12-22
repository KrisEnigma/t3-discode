import { describe, expect, it } from "vitest";
import { checkDiscordAccess, sanitizeErrorForDiscord } from "../src/discord/security.js";
import { redactSensitive } from "../src/logger.js";

describe("security and redaction", () => {
  const policy = {
    discordGuildId: "111111111111111111",
    allowedUserIds: new Set(["222222222222222222"]),
  };

  it("allows only the configured guild and allowlisted user", () => {
    expect(checkDiscordAccess(policy, "111111111111111111", "222222222222222222").allowed).toBe(true);
    expect(checkDiscordAccess(policy, "999999999999999999", "222222222222222222").allowed).toBe(false);
    expect(checkDiscordAccess(policy, null, "222222222222222222").allowed).toBe(false);
    expect(checkDiscordAccess(policy, "111111111111111111", "333333333333333333").allowed).toBe(false);
  });

  it("redacts bearer tokens and endpoint URLs from Discord errors and logs", () => {
    const err = new Error("POST https://prod-secret.t3coderelay.com/mcp failed with Bearer abc123456789xyz");
    const safe = sanitizeErrorForDiscord(err);
    expect(safe).not.toContain("t3coderelay.com");
    expect(safe).not.toContain("abc123456789xyz");

    const logSafe = redactSensitive("Authorization: Bearer super_secret_token_12345");
    expect(logSafe).not.toContain("super_secret_token_12345");
  });
});
