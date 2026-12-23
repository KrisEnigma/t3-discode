import {
  ChannelType,
  SlashCommandBuilder,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import { MERGE_METHODS } from "./pr-merge.js";

export interface SlashCommandOptions {
  /** Registers the experimental /usage command (USAGE_ENABLED). */
  usageEnabled?: boolean;
}

export function buildSlashCommands(
  options: SlashCommandOptions = {},
): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  const envsCmd = new SlashCommandBuilder()
    .setName("envs")
    .setDescription("List linked T3 Code environments and their status");

  const projectsCmd = new SlashCommandBuilder()
    .setName("projects")
    .setDescription("List available T3 Code projects")
    .addStringOption((opt) =>
      opt
        .setName("environment")
        .setDescription("Optional environment (name or ID — defaults to channel-bound env)")
        .setRequired(false)
        .setAutocomplete(true),
    );

  const bindCmd = new SlashCommandBuilder()
    .setName("bind")
    .setDescription("Bind this Discord channel to a T3 Code environment and/or project")
    .addStringOption((opt) =>
      opt
        .setName("environment")
        .setDescription("T3 Code environment (name or ID)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("project")
        .setDescription("Optional T3 Code project on that environment (omit to bind whole environment)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addBooleanOption((opt) =>
      opt
        .setName("category")
        .setDescription("Bind this channel's entire Discord category to the chosen environment")
        .setRequired(false),
    );

  const threadsCmd = new SlashCommandBuilder()
    .setName("threads")
    .setDescription("List or search T3 Code threads (with a dropdown to attach any of them)")
    .addStringOption((opt) =>
      opt
        .setName("query")
        .setDescription("Optional search query (matches title, branch, PR, project, or message text)")
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName("project")
        .setDescription("Optional project override (defaults to bound channel project; pass 'all' for all)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("status")
        .setDescription("Optional status filter")
        .addChoices(
          { name: "All (recent & running)", value: "all" },
          { name: "Running / Active", value: "running" },
          { name: "Waiting for input / approval", value: "waiting" },
          { name: "Completed / Idle", value: "completed" },
          { name: "Failed / Interrupted", value: "failed" },
        )
        .setRequired(false),
    )
    .addIntegerOption((opt) =>
      opt
        .setName("limit")
        .setDescription("Number of threads to show (1-25)")
        .setMinValue(1)
        .setMaxValue(25)
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName("environment")
        .setDescription("Optional environment override (name or ID)")
        .setRequired(false)
        .setAutocomplete(true),
    );

  const newCmd = new SlashCommandBuilder()
    .setName("new")
    .setDescription("Start a new T3 Code session (with interactive model & effort picker)")
    .addStringOption((opt) =>
      opt
        .setName("prompt")
        .setDescription("Initial instruction (omit to pick model & effort first, then enter prompt)")
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName("project")
        .setDescription("T3 Code project (defaults to channel-bound project or Scratch)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("provider")
        .setDescription("Provider (e.g. Claude, OpenCode, Antigravity)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("model")
        .setDescription("Model ID (autocompletes based on chosen provider)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("effort")
        .setDescription("Thinking / reasoning effort (e.g. low, medium, high, xhigh, max, ultrathink)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("mode")
        .setDescription("Interaction mode (default or plan)")
        .addChoices(
          { name: "default (execute normally)", value: "default" },
          { name: "plan (plan before editing)", value: "plan" },
        )
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName("title")
        .setDescription("Optional session title")
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName("worktree")
        .setDescription("Optional git base ref (e.g. origin/main) to start in a new worktree")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("environment")
        .setDescription("Optional environment override (name or ID)")
        .setRequired(false)
        .setAutocomplete(true),
    );

  const askCmd = new SlashCommandBuilder()
    .setName("ask")
    .setDescription("Quickly start a new T3 Code thread using your default model & effort")
    .addStringOption((opt) =>
      opt
        .setName("prompt")
        .setDescription("Instruction for the new session")
        .setRequired(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("project")
        .setDescription("T3 Code project (defaults to channel/thread project or Scratch)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("worktree")
        .setDescription("Optional git base ref (e.g. origin/main) to start in a new worktree")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("environment")
        .setDescription("Optional environment override (name or ID)")
        .setRequired(false)
        .setAutocomplete(true),
    );

  const attachCmd = new SlashCommandBuilder()
    .setName("attach")
    .setDescription("Attach an existing/running T3 Code thread to a Discord thread")
    .addStringOption((opt) =>
      opt
        .setName("thread_id")
        .setDescription("Pick an existing T3 Code thread or paste its ID")
        .setRequired(true)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("environment")
        .setDescription("Optional environment override (name or ID)")
        .setRequired(false)
        .setAutocomplete(true),
    );

  const sendCmd = new SlashCommandBuilder()
    .setName("send")
    .setDescription("Send a prompt to the current mapped T3 Code thread (or specify thread_id)")
    .addStringOption((opt) =>
      opt
        .setName("message")
        .setDescription("Instruction to send to the agent")
        .setRequired(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("thread_id")
        .setDescription("Optional T3 Code thread ID (defaults to current Discord thread)")
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName("mode")
        .setDescription("Delivery mode when agent is busy")
        .addChoices(
          { name: "auto (start, steer, or queue)", value: "auto" },
          { name: "queue (wait for next turn)", value: "queue" },
          { name: "steer (guide mid-turn)", value: "steer" },
          { name: "restart (interrupt and restart)", value: "restart" },
        )
        .setRequired(false),
    )
    .addBooleanOption((opt) =>
      opt
        .setName("fresh_context")
        .setDescription("Start a new provider session without earlier context (like /clear)")
        .setRequired(false),
    );

  const statusCmd = new SlashCommandBuilder()
    .setName("status")
    .setDescription("Show execution status for the current (or specified) T3 Code thread")
    .addStringOption((opt) =>
      opt
        .setName("thread_id")
        .setDescription("Optional T3 Code thread ID")
        .setRequired(false),
    );

  const stopCmd = new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Interrupt the active agent turn in the current (or specified) T3 Code thread")
    .addStringOption((opt) =>
      opt
        .setName("thread_id")
        .setDescription("Optional T3 Code thread ID")
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName("reason")
        .setDescription("Optional reason for stopping")
        .setRequired(false),
    )
    .addBooleanOption((opt) =>
      opt
        .setName("force")
        .setDescription("Force-stop a stuck run after normal Stop fails (may kill the agent process)")
        .setRequired(false),
    );

  const modelsCmd = new SlashCommandBuilder()
    .setName("models")
    .setDescription("List available T3 Code providers/models, or switch model & thinking effort for this thread")
    .addStringOption((opt) =>
      opt
        .setName("provider")
        .setDescription("Provider to switch this thread to")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("model")
        .setDescription("Model to switch this thread to")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("effort")
        .setDescription("Thinking / reasoning effort (e.g. low, medium, high, xhigh, max, ultrathink)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("environment")
        .setDescription("Optional environment (name or ID — defaults to thread/channel env)")
        .setRequired(false)
        .setAutocomplete(true),
    );

  const answerCmd = new SlashCommandBuilder()
    .setName("answer")
    .setDescription("Answer a pending agent question in this thread (does not bypass approvals)")
    .addStringOption((opt) =>
      opt
        .setName("response")
        .setDescription("Your answer to the agent's question")
        .setRequired(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("request_id")
        .setDescription("Optional request ID (auto-detected if only one question is pending)")
        .setRequired(false),
    );

  const usageCmd = new SlashCommandBuilder()
    .setName("usage")
    .setDescription("Experimental: show live Claude rate limits (5h / 7d) and T3 Code token/cost summary")
    .addIntegerOption((opt) =>
      opt
        .setName("days")
        .setDescription("Number of active days to summarize from T3 Code cache (1-30, default 7)")
        .setMinValue(1)
        .setMaxValue(30)
        .setRequired(false),
    );

  const doneCmd = new SlashCommandBuilder()
    .setName("done")
    .setDescription("Settle the T3 Code thread and archive this Discord thread")
    .addBooleanOption((opt) =>
      opt
        .setName("archive_t3")
        .setDescription("Also archive (not just settle) the thread in T3 Code (default: false)")
        .setRequired(false),
    );

  const secretCmd = new SlashCommandBuilder()
    .setName("secret")
    .setDescription("Pass a secret to this thread via a private modal (never posted to Discord)");

  const queueCmd = new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Queue a message for the next turn (no steering), or manage queued messages")
    .addStringOption((opt) =>
      opt
        .setName("message")
        .setDescription("Optional message to queue for the next turn (omit to view/manage queue)")
        .setRequired(false),
    );

  const deleteCmd = new SlashCommandBuilder()
    .setName("delete")
    .setDescription("Archive the T3 Code thread and permanently delete this Discord thread");

  const renameCmd = new SlashCommandBuilder()
    .setName("rename")
    .setDescription("Rename this thread, or omit title to regenerate its name via T3 Code")
    .addStringOption((opt) =>
      opt
        .setName("title")
        .setDescription("New thread title (omit to regenerate automatically)")
        .setRequired(false),
    );

  const syncCmd = new SlashCommandBuilder()
    .setName("sync")
    .setDescription("Sync T3 Code projects into Discord channels (creates & binds missing channels)")
    .addStringOption((opt) =>
      opt
        .setName("environment")
        .setDescription("Optional environment to sync (omit to sync all bound categories)")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addBooleanOption((opt) =>
      opt
        .setName("forum")
        .setDescription("Create missing project channels as Forum channels (default: false)")
        .setRequired(false),
    );

  const opsCmd = new SlashCommandBuilder()
    .setName("ops")
    .setDescription("Configure the live OPS dashboard and inbox alert channels")
    .addChannelOption((opt) =>
      opt
        .setName("dashboard")
        .setDescription("Text channel for the live pinned OPS dashboard")
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(false),
    )
    .addChannelOption((opt) =>
      opt
        .setName("inbox")
        .setDescription("Text channel for unified inbox alerts")
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(false),
    );

  const forkCmd = new SlashCommandBuilder()
    .setName("fork")
    .setDescription("Fork this T3 Code thread's context into a new thread & Discord thread")
    .addStringOption((opt) =>
      opt
        .setName("title")
        .setDescription("Optional title for the forked thread")
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName("run_id")
        .setDescription("Optional run ID to fork from (defaults to latest stable run)")
        .setRequired(false),
    );

  const schedulesCmd = new SlashCommandBuilder()
    .setName("schedules")
    .setDescription("View, run, pause/resume, or delete T3 Code scheduled tasks")
    .addSubcommand((sub) =>
      sub
        .setName("list")
        .setDescription("List scheduled tasks with quick Run / Pause buttons")
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Optional environment (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        )
        .addStringOption((opt) =>
          opt
            .setName("project")
            .setDescription("Optional project filter")
            .setRequired(false)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("run")
        .setDescription("Trigger a scheduled task immediately")
        .addStringOption((opt) =>
          opt
            .setName("task")
            .setDescription("Scheduled task to run")
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Optional environment (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("toggle")
        .setDescription("Pause or resume a scheduled task")
        .addStringOption((opt) =>
          opt
            .setName("task")
            .setDescription("Scheduled task to pause or resume")
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addBooleanOption((opt) =>
          opt
            .setName("enabled")
            .setDescription("true to resume, false to pause")
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Optional environment (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("delete")
        .setDescription("Delete a scheduled task")
        .addStringOption((opt) =>
          opt
            .setName("task")
            .setDescription("Scheduled task to delete")
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Optional environment (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        ),
    );

  const prCmd = new SlashCommandBuilder()
    .setName("pr")
    .setDescription("Show linked PRs and CI logs, re-run checks, or merge")
    .addSubcommand((sub) =>
      sub
        .setName("status")
        .setDescription("Show linked PRs and CI check status")
        .addIntegerOption((opt) =>
          opt
            .setName("number")
            .setDescription("Optional PR number (auto-detected from thread's linked PRs)")
            .setMinValue(1)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("repository")
            .setDescription("Optional owner/repo (auto-detected from thread's linked PRs)")
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Optional environment (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("logs")
        .setDescription("Fetch tail of failing CI check logs")
        .addStringOption((opt) =>
          opt
            .setName("check")
            .setDescription("Optional specific check name")
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName("number")
            .setDescription("Optional PR number")
            .setMinValue(1)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("repository")
            .setDescription("Optional owner/repo")
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Optional environment (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("rerun")
        .setDescription("Re-run failing CI checks for this PR")
        .addStringOption((opt) =>
          opt
            .setName("check")
            .setDescription("Optional specific check name to re-run")
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName("number")
            .setDescription("Optional PR number")
            .setMinValue(1)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("repository")
            .setDescription("Optional owner/repo")
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Optional environment (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("merge")
        .setDescription("Merge this thread's PR, after you confirm")
        .addStringOption((opt) =>
          opt
            .setName("method")
            .setDescription("How to merge (default: the repository's usual way)")
            .setRequired(false)
            .addChoices(...MERGE_METHODS.map((method) => ({ name: method, value: method }))),
        )
        .addIntegerOption((opt) =>
          opt
            .setName("number")
            .setDescription("Optional PR number")
            .setMinValue(1)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("repository")
            .setDescription("Optional owner/repo")
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Optional environment (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        ),
    );

  const projectCmd = new SlashCommandBuilder()
    .setName("project")
    .setDescription("Create or clone a T3 Code project on any linked machine")
    .addSubcommand((sub) =>
      sub
        .setName("create")
        .setDescription("Register a new project (or create a fresh git repo if workspace_root is omitted)")
        .addStringOption((opt) =>
          opt
            .setName("title")
            .setDescription("Project display name")
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName("workspace_root")
            .setDescription("Optional existing or new folder path (omit to create a fresh git repo)")
            .setRequired(false),
        )
        .addBooleanOption((opt) =>
          opt
            .setName("create_dir")
            .setDescription("Create workspace_root directory if missing (default: true when path given)")
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Target machine (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        )
        .addBooleanOption((opt) =>
          opt
            .setName("create_channel")
            .setDescription("Also create & bind a Discord channel in this machine's category (default: true)")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("clone")
        .setDescription("Clone a git repository onto a machine and register it as a T3 Code project")
        .addStringOption((opt) =>
          opt
            .setName("repo")
            .setDescription("Git URL (https/ssh) or owner/repo shorthand")
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName("destination_path")
            .setDescription("Folder path to clone into on the target machine")
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName("title")
            .setDescription("Optional project display name (defaults to repo name)")
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("protocol")
            .setDescription("Clone protocol")
            .addChoices(
              { name: "auto", value: "auto" },
              { name: "https", value: "https" },
              { name: "ssh", value: "ssh" },
            )
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName("environment")
            .setDescription("Target machine (name or ID)")
            .setRequired(false)
            .setAutocomplete(true),
        )
        .addBooleanOption((opt) =>
          opt
            .setName("create_channel")
            .setDescription("Also create & bind a Discord channel in this machine's category (default: true)")
            .setRequired(false),
        ),
    );

  const mcpsCmd = new SlashCommandBuilder()
    .setName("mcps")
    .setDescription("Inspect MCP servers configured on one machine or compare across all machines")
    .addStringOption((opt) =>
      opt
        .setName("environment")
        .setDescription("Environment to inspect, or 'all' to compare Local + all linked machines")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("project")
        .setDescription("Optional project to inspect project-specific MCP servers")
        .setRequired(false)
        .setAutocomplete(true),
    );

  const cmdCmd = new SlashCommandBuilder()
    .setName("cmd")
    .setDescription("Run a custom T3 Code / project slash command (e.g. check, build-ads, compact)")
    .addStringOption((opt) =>
      opt
        .setName("name")
        .setDescription("Custom slash command name (without leading / — autocompletes project commands)")
        .setRequired(true)
        .setAutocomplete(true),
    )
    .addStringOption((opt) =>
      opt
        .setName("args")
        .setDescription("Optional arguments to pass to the command")
        .setRequired(false),
    )
    .addBooleanOption((opt) =>
      opt
        .setName("launch_now")
        .setDescription("In a project channel, launch immediately with your default model (default: false)")
        .setRequired(false),
    );

  const helpCmd = new SlashCommandBuilder()
    .setName("help")
    .setDescription("How to use this bot");

  return [
    helpCmd.toJSON(),
    envsCmd.toJSON(),
    projectsCmd.toJSON(),
    projectCmd.toJSON(),
    mcpsCmd.toJSON(),
    bindCmd.toJSON(),
    threadsCmd.toJSON(),
    newCmd.toJSON(),
    askCmd.toJSON(),
    cmdCmd.toJSON(),
    attachCmd.toJSON(),
    sendCmd.toJSON(),
    statusCmd.toJSON(),
    stopCmd.toJSON(),
    modelsCmd.toJSON(),
    answerCmd.toJSON(),
    ...(options.usageEnabled ? [usageCmd.toJSON()] : []),
    doneCmd.toJSON(),
    secretCmd.toJSON(),
    queueCmd.toJSON(),
    deleteCmd.toJSON(),
    renameCmd.toJSON(),
    syncCmd.toJSON(),
    opsCmd.toJSON(),
    forkCmd.toJSON(),
    schedulesCmd.toJSON(),
    prCmd.toJSON(),
  ];
}
