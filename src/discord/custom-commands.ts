import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface CustomSlashCommand {
  name: string;
  description?: string;
  template: string;
  sourcePath: string;
  scope: "project" | "global";
  sourceKind: "command" | "skill";
}

export const KNOWN_BUILTIN_SLASH_COMMANDS: ReadonlyArray<{
  name: string;
  description: string;
}> = [
  { name: "plan", description: "Plan step-by-step before editing" },
  { name: "compact", description: "Compact / summarize conversation context" },
  { name: "clear", description: "Start a fresh session without earlier context" },
  { name: "review", description: "Review recent changes" },
  { name: "goal", description: "Run thoroughly until the goal is fully achieved" },
  { name: "boost", description: "Deep thinking, planning, and rigorous verification" },
  { name: "grill-me", description: "Interactive design alignment interview" },
  { name: "learn", description: "Persist a lesson or behavior for future tasks" },
  { name: "teamwork", description: "Coordinate a team of autonomous agents" },
  { name: "browser", description: "Use browser automation tools" },
  { name: "schedule", description: "Create a recurring schedule or one-shot timer" },
];

const KNOWN_BUILTIN_SET = new Set(KNOWN_BUILTIN_SLASH_COMMANDS.map((c) => c.name));

const PROJECT_COMMAND_DIRS = [
  ".opencode/commands",
  ".claude/commands",
  ".t3/commands",
  ".agents/commands",
  ".cursor/commands",
  ".gemini/commands",
];

const PROJECT_SKILL_DIRS = [".claude/skills", ".agents/skills"];

function getGlobalCommandDirs(homeDir: string): string[] {
  return [
    path.join(homeDir, ".config", "opencode", "commands"),
    path.join(homeDir, ".claude", "commands"),
    path.join(homeDir, ".t3", "commands"),
    path.join(homeDir, ".codex", "prompts"),
  ];
}

export function parseMarkdownFrontmatter(raw: string): {
  description?: string;
  name?: string;
  body: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { body: raw.trim() };
  }
  const yamlBlock = match[1] ?? "";
  const body = (match[2] ?? "").trim();
  let description: string | undefined;
  let name: string | undefined;

  for (const line of yamlBlock.split(/\r?\n/)) {
    const kv = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.+?)\s*$/);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const val = kv[2]!.replace(/^["']|["']$/g, "").trim();
    if (key === "description" && val) description = val;
    if (key === "name" && val) name = val;
  }
  return { description, name, body };
}

function scanCommandDir(
  dir: string,
  scope: "project" | "global",
  into: Map<string, CustomSlashCommand>,
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);

    if (entry.isFile() && /\.md$/i.test(entry.name)) {
      const cmdName = entry.name.replace(/\.md$/i, "").toLowerCase();
      if (!cmdName || into.has(cmdName)) continue;
      try {
        const raw = fs.readFileSync(fullPath, "utf8");
        const parsed = parseMarkdownFrontmatter(raw);
        if (!parsed.body) continue;
        into.set(cmdName, {
          name: cmdName,
          description: parsed.description,
          template: parsed.body,
          sourcePath: fullPath,
          scope,
          sourceKind: "command",
        });
      } catch {
        // Ignore unreadable files
      }
    } else if (entry.isDirectory()) {
      // Support 1-level nested commands like `.claude/commands/git/commit.md` -> `git:commit`
      let subEntries: fs.Dirent[];
      try {
        subEntries = fs.readdirSync(fullPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const sub of subEntries) {
        if (!sub.isFile() || !/\.md$/i.test(sub.name)) continue;
        const subName = `${entry.name}:${sub.name.replace(/\.md$/i, "")}`.toLowerCase();
        if (into.has(subName)) continue;
        const subPath = path.join(fullPath, sub.name);
        try {
          const raw = fs.readFileSync(subPath, "utf8");
          const parsed = parseMarkdownFrontmatter(raw);
          if (!parsed.body) continue;
          into.set(subName, {
            name: subName,
            description: parsed.description,
            template: parsed.body,
            sourcePath: subPath,
            scope,
            sourceKind: "command",
          });
        } catch {
          // Ignore unreadable files
        }
      }
    }
  }
}

function scanSkillDir(
  dir: string,
  scope: "project" | "global",
  into: Map<string, CustomSlashCommand>,
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const skillFile = path.join(dir, entry.name, "SKILL.md");
    try {
      if (!fs.existsSync(skillFile)) continue;
      const raw = fs.readFileSync(skillFile, "utf8");
      const parsed = parseMarkdownFrontmatter(raw);
      const skillName = (parsed.name ?? entry.name).toLowerCase();
      if (!skillName || into.has(skillName) || !parsed.body) continue;
      into.set(skillName, {
        name: skillName,
        description: parsed.description,
        template: parsed.body,
        sourcePath: skillFile,
        scope,
        sourceKind: "skill",
      });
    } catch {
      // Ignore unreadable skills
    }
  }
}

/**
 * Discovers custom slash commands and project skills from disk for a local T3 Code workspace.
 * Project-level commands take precedence over global commands.
 */
export function discoverCustomCommands(
  workspaceRoot?: string,
  options?: { homeDir?: string; includeGlobal?: boolean },
): CustomSlashCommand[] {
  const found = new Map<string, CustomSlashCommand>();

  if (workspaceRoot) {
    for (const rel of PROJECT_COMMAND_DIRS) {
      scanCommandDir(path.join(workspaceRoot, rel), "project", found);
    }
    for (const rel of PROJECT_SKILL_DIRS) {
      scanSkillDir(path.join(workspaceRoot, rel), "project", found);
    }
  }

  if (options?.includeGlobal !== false) {
    const homeDir = options?.homeDir ?? os.homedir();
    for (const dir of getGlobalCommandDirs(homeDir)) {
      scanCommandDir(dir, "global", found);
    }
  }

  return Array.from(found.values()).sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === "project" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function expandCustomCommand(command: CustomSlashCommand, args?: string): string {
  const trimmedArgs = args?.trim() ?? "";
  let body = command.template;
  let usedArgsPlaceholder = false;

  if (/\$ARGUMENTS\b/.test(body)) {
    body = body.replace(/\$ARGUMENTS\b/g, trimmedArgs);
    usedArgsPlaceholder = true;
  }

  if (/\$\d+\b/.test(body)) {
    const parts = trimmedArgs ? trimmedArgs.split(/\s+/) : [];
    body = body.replace(/\$(\d+)\b/g, (_m, idxStr: string) => {
      const idx = Number.parseInt(idxStr, 10) - 1;
      return idx >= 0 && idx < parts.length ? parts[idx]! : "";
    });
    usedArgsPlaceholder = true;
  }

  const header = `/${command.name}${trimmedArgs ? ` ${trimmedArgs}` : ""}`;
  if (trimmedArgs && !usedArgsPlaceholder) {
    return `${header}\n\n${body}\n\nArguments: ${trimmedArgs}`;
  }
  return `${header}\n\n${body}`;
}

export interface ParsedSlashShorthand {
  prefix: "!" | "//" | "\\/";
  name: string;
  args: string;
}

/**
 * Matches `!cmd args`, `//cmd args`, or `\/cmd args` at the start of a Discord message.
 */
export function parseSlashCommandShorthand(text: string): ParsedSlashShorthand | undefined {
  const trimmed = text.trim();
  const match = trimmed.match(/^(!|\/\/|\\\/)([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?:\s+([\s\S]*))?$/);
  if (!match) return undefined;
  return {
    prefix: match[1] as "!" | "//" | "\\/",
    name: match[2]!.toLowerCase(),
    args: (match[3] ?? "").trim(),
  };
}

export interface ResolvedSlashCommand {
  commandName: string;
  args: string;
  prompt: string;
  expanded: boolean;
  matchedCommand?: CustomSlashCommand;
}

/**
 * Resolves a `/cmd` invocation (explicit command name + optional args).
 * If a matching local custom command file exists, expands its markdown template so it works
 * across every provider (OpenCode, Claude, Antigravity, Codex, Grok Build).
 * Otherwise sends `/<name> [args]` verbatim (for built-in or remote machine commands).
 */
export function resolveExplicitSlashCommand(
  rawName: string,
  args?: string,
  workspaceRoot?: string,
  options?: { homeDir?: string; includeGlobal?: boolean },
): ResolvedSlashCommand {
  const name = rawName.trim().replace(/^\/+/, "").toLowerCase();
  const trimmedArgs = args?.trim() ?? "";
  const commands = discoverCustomCommands(workspaceRoot, options);
  const matched = commands.find((c) => c.name === name);
  if (matched) {
    return {
      commandName: matched.name,
      args: trimmedArgs,
      prompt: expandCustomCommand(matched, trimmedArgs),
      expanded: true,
      matchedCommand: matched,
    };
  }
  return {
    commandName: name,
    args: trimmedArgs,
    prompt: `/${name}${trimmedArgs ? ` ${trimmedArgs}` : ""}`,
    expanded: false,
  };
}

/**
 * Resolves message shorthands (`!cmd`, `//cmd`, `\/cmd`) in Discord messages.
 * - `//cmd` and `\/cmd` always resolve (expanding local commands if found, else forwarding `/cmd`).
 * - `!cmd` only resolves when it matches a discovered custom command or a known built-in T3 command,
 *   avoiding false positives on normal messages starting with `!`.
 */
export function resolveSlashCommandShorthand(
  text: string,
  workspaceRoot?: string,
  options?: { homeDir?: string; includeGlobal?: boolean },
): ResolvedSlashCommand | undefined {
  const parsed = parseSlashCommandShorthand(text);
  if (!parsed) return undefined;

  const commands = discoverCustomCommands(workspaceRoot, options);
  const matched = commands.find((c) => c.name === parsed.name);
  if (matched) {
    return {
      commandName: matched.name,
      args: parsed.args,
      prompt: expandCustomCommand(matched, parsed.args),
      expanded: true,
      matchedCommand: matched,
    };
  }

  if (parsed.prefix === "//" || parsed.prefix === "\\/" || KNOWN_BUILTIN_SET.has(parsed.name)) {
    return {
      commandName: parsed.name,
      args: parsed.args,
      prompt: `/${parsed.name}${parsed.args ? ` ${parsed.args}` : ""}`,
      expanded: false,
    };
  }

  return undefined;
}
