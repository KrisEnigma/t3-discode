import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  fetchCursorCliUsageLimits,
  fetchDeepSeekLiveLimits,
  fetchLiveUsageLimitLines,
  fetchT3ProviderLiveLimits,
  formatResetCountdown,
  formatTokensCompact,
  formatT3ProviderUsageLimitLines,
  parseAntigravityUsageJson,
  parseCursorCurrentPeriodUsage,
  parseDeepSeekBalanceJson,
  readT3UsageSummary,
  renderProgressBar,
  resetUsageLimitCacheForTests,
} from "../src/discord/usage.js";

describe("usage helpers", () => {
  it("renders progress bars, compact tokens, and reset countdowns", () => {
    expect(renderProgressBar(0, 10)).toBe("░░░░░░░░░░");
    expect(renderProgressBar(73, 10)).toBe("███████░░░");
    expect(renderProgressBar(100, 10)).toBe("██████████");

    expect(formatTokensCompact(850)).toBe("850");
    expect(formatTokensCompact(12_500)).toBe("12.5k");
    expect(formatTokensCompact(3_400_000)).toBe("3.4M");

    const now = Date.parse("2026-12-18T00:00:00Z");
    const countdown = formatResetCountdown("2026-12-18T03:30:00Z", now, "Europe/Berlin");
    expect(countdown).toContain("resets in 3h 30m");
  });

  it("parses agy usage --json groups and buckets into formatted quota lines", () => {
    const sample = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  window: "weekly",
                  remaining_fraction: 0.72,
                  reset_time: "2026-12-23T19:53:53Z",
                },
                {
                  window: "5h",
                  remaining_fraction: 0.5,
                  reset_time: "2026-12-18T03:36:21Z",
                },
              ],
            },
          ],
        },
      },
    });
    const lines = parseAntigravityUsageJson(sample, Date.parse("2026-12-18T00:44:00Z"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Gemini Models (5h)");
    expect(lines[0]).toContain("`█████░░░░░` **50% left**");
    expect(lines[1]).toContain("Gemini Models (7d)");
    expect(lines[1]).toContain("`███████░░░` **72% left**");
  });

  it("summarizes T3 Code usage cache by provider for the requested day window", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "t3-usage-test-"));
    const cacheFile = path.join(tmpDir, "usage.json");
    try {
      await fs.writeFile(
        cacheFile,
        JSON.stringify({
          entries: [
            {
              summary: {
                timeZone: "Europe/Berlin",
                untilDay: "2026-12-16",
                buckets: [
                  {
                    day: "2026-12-15",
                    provider: "claude",
                    model: "claude-opus-5-5",
                    totals: { uncachedInputTokens: 1000, cachedInputTokens: 9000, outputTokens: 500 },
                    costUsd: 12.5,
                    cacheSavingsUsd: 40.0,
                    sessions: 3,
                  },
                  {
                    day: "2026-12-16",
                    provider: "opencode",
                    model: "muse-ember-1.1-free",
                    totals: { uncachedInputTokens: 2000, cachedInputTokens: 50000, outputTokens: 1000 },
                    costUsd: 0,
                    cacheSavingsUsd: 0,
                    sessions: 2,
                  },
                ],
              },
            },
          ],
        }),
      );

      const summary = await readT3UsageSummary(7, cacheFile);
      expect(summary.daysIncluded).toBe(2);
      expect(summary.totalCostUsd).toBe(12.5);
      expect(summary.totalCacheSavingsUsd).toBe(40);
      expect(summary.providers[0]?.provider).toBe("claude");
      expect(summary.providers[1]?.provider).toBe("opencode");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("formats Cursor/Grok provider cache usage limits and skips dedicated providers", () => {
    const now = Date.parse("2026-12-21T23:30:00Z");
    const lines = formatT3ProviderUsageLimitLines(
      [
        {
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          displayName: "Claude",
          usageLimits: { windows: [{ id: "five_hour", label: "Session", usedPercent: 50 }] },
        },
        {
          instanceId: "antigravity",
          driver: "antigravity",
          displayName: "Antigravity",
          usageLimits: { windows: [{ id: "gemini-5h", label: "Session", usedPercent: 50 }] },
        },
        {
          instanceId: "cursor_grok_work",
          driver: "cursor",
          displayName: "Grok Work",
          usageLimits: {
            windows: [
              {
                id: "autoPercentUsed",
                kind: "monthly",
                label: "Cursor Models",
                usedPercent: 0.38461538461538464,
                resetsAt: "2026-12-27T20:31:13.110Z",
                windowDurationMins: 10080,
              },
              {
                id: "totalPercentUsed",
                kind: "monthly",
                label: "Overall",
                usedPercent: 25,
                resetsAt: "2026-12-27T20:31:13.110Z",
                windowDurationMins: 10080,
              },
            ],
          },
        },
      ],
      now,
      "Europe/Berlin",
    );

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Grok Work — Cursor Models");
    expect(lines[0]).toContain("`██████████` **99.6% left**");
    expect(lines[0]).toContain("resets in 5d");
    expect(lines[1]).toContain("Grok Work — Overall");
    expect(lines[1]).toContain("`████████░░` **75% left**");
  });

  it("reads Cursor/Grok limits from the T3 provider cache directory", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "t3-provider-cache-test-"));
    try {
      await fs.writeFile(
        path.join(tmpDir, "cursor_grok_work.json"),
        JSON.stringify({
          instanceId: "cursor_grok_work",
          driver: "cursor",
          displayName: "Grok Work",
          usageLimits: {
            windows: [
              {
                id: "totalPercentUsed",
                label: "Overall",
                usedPercent: 40,
                resetsAt: "2026-12-27T20:31:13.110Z",
              },
            ],
          },
        }),
      );
      await fs.writeFile(
        path.join(tmpDir, "claudeAgent.json"),
        JSON.stringify({
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          usageLimits: { windows: [{ id: "five_hour", label: "Session", usedPercent: 10 }] },
        }),
      );
      await fs.writeFile(path.join(tmpDir, "broken.json"), "{not valid json");

      const result = await fetchT3ProviderLiveLimits("Europe/Berlin", tmpDir, {
        fetchCursorCli: async () => ({ windows: [] }),
        settingsPath: path.join(tmpDir, "missing-settings.json"),
        cursorAuthFilePath: path.join(tmpDir, "missing-auth.json"),
      });
      expect(result.error).toBeUndefined();
      expect(result.lines).toHaveLength(1);
      expect(result.lines[0]).toContain("Grok Work — Overall");
      expect(result.lines[0]).toContain("**60% left**");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("formats DeepSeek balance JSON with remaining funds and only shown breakdown", () => {
    const lines = parseDeepSeekBalanceJson(
      JSON.stringify({
        is_available: true,
        balance_infos: [
          { currency: "USD", total_balance: "3.67", granted_balance: "0.00", topped_up_balance: "3.67" },
        ],
      }),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("DeepSeek");
    expect(lines[0]).toContain("**$3.67 left**");
    expect(lines[0]).not.toContain("topped-up");

    const low = parseDeepSeekBalanceJson(
      JSON.stringify({
        is_available: true,
        balance_infos: [{ currency: "USD", total_balance: "0.50", granted_balance: "0.20", topped_up_balance: "0.30" }],
      }),
    );
    expect(low[0]).toContain("🔴");
    expect(low[0]).toContain("topped-up $0.30 · granted $0.20");

    const unavailable = parseDeepSeekBalanceJson(
      JSON.stringify({ is_available: false, balance_infos: [{ currency: "USD", total_balance: "0.00" }] }),
    );
    expect(unavailable[0]).toContain("unavailable");
  });

  it("parses Cursor enterprise pooled spend and personal plan usage", () => {
    const enterprise = parseCursorCurrentPeriodUsage(
      JSON.stringify({
        billingCycleStart: "1796083200000",
        billingCycleEnd: "1798761600000",
        planUsage: { autoPercentUsed: 0, apiPercentUsed: 0, totalPercentUsed: 0 },
        spendLimitUsage: {
          pooledUsed: 0,
          limitType: "team",
          overallLimit: 10000,
          overallUsed: 10011,
          overallRemaining: 0,
        },
      }),
    );
    expect(enterprise).toHaveLength(1);
    expect(enterprise[0]?.label).toBe("Monthly usage");
    expect(enterprise[0]?.usedPercent).toBeCloseTo(100.11, 2);
    expect(enterprise[0]?.detail).toBe("$100.11 / $100.00");
    expect(enterprise[0]?.resetsAt).toBe("2027-01-01T00:00:00.000Z");

    const personal = parseCursorCurrentPeriodUsage(
      JSON.stringify({
        billingCycleEnd: "1798546261350",
        planUsage: { autoPercentUsed: 25, apiPercentUsed: 50, totalPercentUsed: 40 },
      }),
    );
    expect(personal.map((w) => w.label)).toEqual(["Overall", "Cursor Models", "Other Models"]);
    expect(personal.map((w) => w.usedPercent)).toEqual([40, 25, 50]);

    const same = parseCursorCurrentPeriodUsage(
      JSON.stringify({
        billingCycleEnd: String(Date.now() + 5 * 86_400_000 + 3_600_000),
        planUsage: { autoPercentUsed: 41.82692307692308, totalPercentUsed: 41.82692307692308 },
      }),
    );
    expect(same).toHaveLength(1);
    expect(same[0]?.label).toBe("Overall");
  });

  it("fetches Cursor CLI enterprise usage with pooled spend and adds it to provider limits", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cursor-cli-usage-test-"));
    try {
      const authFile = path.join(tmpDir, "auth.json");
      await fs.writeFile(authFile, JSON.stringify({ accessToken: "test-cursor-token" }));
      const fetchImpl = vi.fn(async () =>
        new Response(
          JSON.stringify({
            billingCycleEnd: "1798761600000",
            spendLimitUsage: { overallLimit: 10000, overallUsed: 10011, limitType: "team" },
          }),
          { status: 200 },
        ),
      );
      const result = await fetchCursorCliUsageLimits({
        authFilePath: authFile,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        refreshAuth: async () => undefined,
      });
      expect(result.error).toBeUndefined();
      expect(result.windows[0]?.label).toBe("Monthly usage");
      const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
      expect(JSON.parse(String(init.body))).toEqual({ includePooledUsage: true });

      const cacheDir = path.join(tmpDir, "caches");
      await fs.mkdir(cacheDir);
      await fs.writeFile(
        path.join(cacheDir, "cursor.json"),
        JSON.stringify({
          instanceId: "cursor",
          driver: "cursor",
          displayName: "Grok Build",
          enabled: true,
          status: "ready",
          usageLimits: { windows: [], unavailable: { reason: "unsupported" } },
        }),
      );
      const lines = await fetchT3ProviderLiveLimits("Europe/Berlin", cacheDir, {
        compact: true,
        settingsPath: path.join(tmpDir, "missing-settings.json"),
        fetchCursorCli: async () => ({
          windows: [
            {
              label: "Monthly usage",
              usedPercent: 100.11,
              resetsAt: "2027-01-01T00:00:00.000Z",
              detail: "$100.11 / $100.00",
            },
          ],
        }),
      });
      expect(lines.error).toBeUndefined();
      expect(lines.lines).toHaveLength(1);
      expect(lines.lines[0]).toContain("Grok Build·Monthly");
      expect(lines.lines[0]).toContain("**0%**");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("queries enabled Cursor API-key accounts live and uses fresh planUsage percent", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cursor-live-test-"));
    try {
      const settingsPath = path.join(tmpDir, "settings.json");
      const secretsDir = path.join(tmpDir, "secrets");
      const cacheDir = path.join(tmpDir, "caches");
      await fs.mkdir(secretsDir);
      await fs.mkdir(cacheDir);
      await fs.writeFile(
        settingsPath,
        JSON.stringify({
          providerInstances: {
            cursor_grok_work: {
              driver: "cursor",
              displayName: "Grok Work",
              enabled: true,
              environment: [{ name: "CURSOR_API_KEY", value: "", sensitive: true, valueRedacted: true }],
            },
          },
        }),
      );
      const enc = (s: string) => Buffer.from(s, "utf8").toString("base64url").replace(/=+$/, "");
      await fs.writeFile(
        path.join(secretsDir, `provider-env-${enc("cursor_grok_work")}-${enc("CURSOR_API_KEY")}.bin`),
        "grok_test_key",
      );
      const fetchImpl = vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.endsWith("/auth/exchange_user_api_key")) {
          return new Response(JSON.stringify({ accessToken: "exchanged-token" }), { status: 200 });
        }
        if (u.endsWith("/GetCurrentPeriodUsage")) {
          return new Response(
            JSON.stringify({
              billingCycleStart: "1797798673110",
              billingCycleEnd: String(Date.now() + 5 * 86_400_000 + 3_600_000),
              planUsage: { autoPercentUsed: 41.82692307692308, totalPercentUsed: 41.82692307692308 },
              spendLimitUsage: { limitType: "user" },
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      });
      const result = await fetchT3ProviderLiveLimits("Europe/Berlin", cacheDir, {
        compact: true,
        settingsPath,
        secretsDir,
        fetchCursorCli: async () => ({ windows: [] }),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      expect(result.error).toBeUndefined();
      expect(result.lines).toHaveLength(1);
      expect(result.lines[0]).toContain("Grok Work·Overall");
      expect(result.lines[0]).toContain("**58.2%**");
      expect(result.lines[0]).toContain("↻5d");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("fetches DeepSeek balance from the API using the provided key", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          is_available: true,
          balance_infos: [
            { currency: "USD", total_balance: "9.25", granted_balance: "0.00", topped_up_balance: "9.25" },
          ],
        }),
        { status: 200 },
      ),
    );
    const result = await fetchDeepSeekLiveLimits({ apiKey: "test-key", fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result.error).toBeUndefined();
    expect(result.lines[0]).toContain("**$9.25 left**");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/user/balance");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
  });

  it("renders compact single-row lines for the operations dashboard", () => {
    const now = Date.parse("2026-12-21T23:30:00Z");
    const agyLines = parseAntigravityUsageJson(
      JSON.stringify({
        command: {
          data: {
            groups: [
              {
                name: "Claude and GPT models",
                buckets: [
                  {
                    window: "weekly",
                    remaining_fraction: 0,
                    reset_time: "2026-12-24T04:56:57Z",
                  },
                ],
              },
            ],
          },
        },
      }),
      now,
      "Europe/Berlin",
      true,
    );
    expect(agyLines[0]).toContain("Claude/GPT 7d");
    expect(agyLines[0]).toContain("**0%**");
    expect(agyLines[0]).toContain("↻2d5h");
    expect(agyLines[0]).not.toContain("resets in");

    const grokLines = formatT3ProviderUsageLimitLines(
      [
        {
          instanceId: "cursor_grok_work",
          driver: "cursor",
          displayName: "Grok Work",
          usageLimits: {
            windows: [
              {
                id: "autoPercentUsed",
                label: "Cursor Models",
                usedPercent: 0.38461538461538464,
                resetsAt: "2026-12-27T20:31:13.110Z",
              },
            ],
          },
        },
      ],
      now,
      "Europe/Berlin",
      true,
    );
    expect(grokLines[0]).toContain("Grok Work·Cursor");
    expect(grokLines[0]).toContain("**99.6%**");
    expect(grokLines[0]).toContain("↻5d21h");
    expect(grokLines[0]).not.toContain("left");
  });

  it("preserves last-good Claude usage lines on HTTP 429 and backs off repeated calls", async () => {
    resetUsageLimitCacheForTests();
    const fetchAgy = vi.fn(async () => ({ lines: ["🟢 **Gemini Models (5h):** `██████████` **100% left**"] }));
    const fetchProviderCache = vi.fn(async () => ({
      lines: ["🟢 **Grok Work — Overall:** `██████████` **100% left**"],
    }));
    const fetchDeepSeek = vi.fn(async () => ({
      lines: ["🟢 **DeepSeek:** **$3.67 left** (topped-up $3.67)"],
    }));
    const fetchClaude = vi
      .fn()
      .mockResolvedValueOnce({
        windows: [{ label: "5-Hour Session", percent: 25 }],
      })
      .mockResolvedValueOnce({
        windows: [],
        error: "Claude usage API returned HTTP 429",
      });

    const t0 = 1_700_000_000_000;
    const first = await fetchLiveUsageLimitLines("Europe/Berlin", {
      fetchClaude,
      fetchAgy,
      fetchProviderCache,
      fetchDeepSeek,
      nowMs: t0,
    });
    expect(first[0]).toContain("Claude 5h");
    expect(first[0]).toContain("**75%**");
    expect(first.some((line) => line.includes("Grok Work — Overall"))).toBe(true);
    expect(first.some((line) => line.includes("DeepSeek"))).toBe(true);
    expect(fetchClaude).toHaveBeenCalledTimes(1);

    // Within 2 min cooldown: skips Anthropic fetch and keeps cached Claude lines
    const cached = await fetchLiveUsageLimitLines("Europe/Berlin", {
      fetchClaude,
      fetchAgy,
      fetchProviderCache,
      fetchDeepSeek,
      nowMs: t0 + 30_000,
    });
    expect(fetchClaude).toHaveBeenCalledTimes(1);
    expect(cached[0]).toContain("Claude 5h");

    // After 2 min cooldown: hits 429, keeps last-good Claude lines instead of vanishing
    const rateLimited = await fetchLiveUsageLimitLines("Europe/Berlin", {
      fetchClaude,
      fetchAgy,
      fetchProviderCache,
      fetchDeepSeek,
      nowMs: t0 + 130_000,
    });
    expect(fetchClaude).toHaveBeenCalledTimes(2);
    expect(rateLimited[0]).toContain("Claude 5h");

    // During 5 min backoff after 429: does NOT re-hit Anthropic
    await fetchLiveUsageLimitLines("Europe/Berlin", {
      fetchClaude,
      fetchAgy,
      fetchProviderCache,
      fetchDeepSeek,
      nowMs: t0 + 260_000,
    });
    expect(fetchClaude).toHaveBeenCalledTimes(2);
    resetUsageLimitCacheForTests();
  });
});
