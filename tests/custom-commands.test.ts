import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildSlashCommands } from "../src/discord/commands.js";
import {
  discoverCustomCommands,
  expandCustomCommand,
  parseMarkdownFrontmatter,
  resolveExplicitSlashCommand,
  resolveSlashCommandShorthand,
} from "../src/discord/custom-commands.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-discord-custom-cmds-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("custom slash commands", () => {
  it("parses YAML frontmatter description and body", () => {
    const parsed = parseMarkdownFrontmatter(
      "---\ndescription: Daily check\n---\nRun `node scripts/daily.mjs` now.",
    );
    expect(parsed.description).toBe("Daily check");
    expect(parsed.body).toBe("Run `node scripts/daily.mjs` now.");
  });

  it("discovers project commands, nested commands, skills, and global commands with project precedence", () => {
    const root = makeTempDir();
    const fakeHome = makeTempDir();

    fs.mkdirSync(path.join(root, ".opencode", "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".opencode", "commands", "check.md"),
      "---\ndescription: Project check\n---\nRun project check.",
    );

    fs.mkdirSync(path.join(root, ".claude", "commands", "git"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".claude", "commands", "git", "ship.md"),
      "Ship branch $1 with note $ARGUMENTS",
    );

    fs.mkdirSync(path.join(root, ".claude", "skills", "deploy-check"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".claude", "skills", "deploy-check", "SKILL.md"),
      "---\nname: deploy-check\ndescription: Verify deploy\n---\nCheck health endpoints.",
    );

    fs.mkdirSync(path.join(fakeHome, ".config", "opencode", "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".config", "opencode", "commands", "check.md"),
      "Global check should be overridden.",
    );
    fs.writeFileSync(
      path.join(fakeHome, ".config", "opencode", "commands", "standup.md"),
      "---\ndescription: Morning standup\n---\nSummarize yesterday.",
    );

    const cmds = discoverCustomCommands(root, { homeDir: fakeHome });
    expect(cmds.map((c) => c.name)).toEqual(["check", "deploy-check", "git:ship", "standup"]);
    const check = cmds.find((c) => c.name === "check")!;
    expect(check.scope).toBe("project");
    expect(check.description).toBe("Project check");
    expect(check.template).toBe("Run project check.");
  });

  it("expands custom commands with $ARGUMENTS, positional args, or appended args", () => {
    const root = makeTempDir();
    const fakeHome = makeTempDir();
    fs.mkdirSync(path.join(root, ".opencode", "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".opencode", "commands", "check.md"),
      "Run daily check script.",
    );
    fs.writeFileSync(
      path.join(root, ".opencode", "commands", "release.md"),
      "Release $1 ($ARGUMENTS).",
    );

    const cmds = discoverCustomCommands(root, { homeDir: fakeHome });
    const check = cmds.find((c) => c.name === "check")!;
    const release = cmds.find((c) => c.name === "release")!;

    expect(expandCustomCommand(check, "--only 2224")).toBe(
      "/check --only 2224\n\nRun daily check script.\n\nArguments: --only 2224",
    );
    expect(expandCustomCommand(release, "v2.0 hotfix")).toBe(
      "/release v2.0 hotfix\n\nRelease v2.0 (v2.0 hotfix).",
    );
  });

  it("resolves !cmd, //cmd, and /cmd without false positives on normal ! messages", () => {
    const root = makeTempDir();
    const fakeHome = makeTempDir();
    fs.mkdirSync(path.join(root, ".opencode", "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".opencode", "commands", "check.md"),
      "Run daily check.",
    );

    // Discovered custom command with !
    const bangCheck = resolveSlashCommandShorthand("!check --summary", root, { homeDir: fakeHome });
    expect(bangCheck?.expanded).toBe(true);
    expect(bangCheck?.commandName).toBe("check");
    expect(bangCheck?.prompt).toContain("Run daily check.");
    expect(bangCheck?.prompt).toContain("--summary");

    // Built-in slash command with !
    const bangCompact = resolveSlashCommandShorthand("!compact", root, { homeDir: fakeHome });
    expect(bangCompact).toEqual({
      commandName: "compact",
      args: "",
      prompt: "/compact",
      expanded: false,
    });

    // Normal message starting with ! does NOT trigger
    expect(resolveSlashCommandShorthand("!important please read this", root, { homeDir: fakeHome })).toBeUndefined();

    // //cmd always forwards verbatim even for remote / unknown commands
    const doubleSlash = resolveSlashCommandShorthand("//remote-cmd arg1 arg2", undefined, {
      homeDir: fakeHome,
    });
    expect(doubleSlash).toEqual({
      commandName: "remote-cmd",
      args: "arg1 arg2",
      prompt: "/remote-cmd arg1 arg2",
      expanded: false,
    });

    // Explicit /cmd resolution
    const explicit = resolveExplicitSlashCommand("/check", "--json", root, { homeDir: fakeHome });
    expect(explicit.expanded).toBe(true);
    expect(explicit.prompt).toContain("Run daily check.");

    // /cmd slash command is registered
    const cmdDef = buildSlashCommands().find((c) => c.name === "cmd");
    expect(cmdDef).toBeDefined();
    expect(cmdDef?.options?.map((o) => o.name)).toEqual(["name", "args", "launch_now"]);
  });
});
