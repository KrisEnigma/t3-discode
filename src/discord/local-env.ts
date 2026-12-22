/**
 * Display names for the T3 Code environment the bot connects to directly.
 * `name` is the optional LOCAL_ENV_LABEL setting (e.g. "Server").
 */

/** "Local (Server)", or "Local" when no name is configured. */
export function localEnvLabel(name?: string): string {
  return name ? `Local (${name})` : "Local";
}

/** Heading used on the OPS dashboard: "Server (Local)", or "Local". */
export function localEnvHeading(name?: string): string {
  return name ? `${name} (Local)` : "Local";
}

/** Short lowercase tag for compact lines: "server", or "local". */
export function localEnvTag(name?: string): string {
  return name ? name.toLowerCase() : "local";
}

/** True when user input refers to the local environment. */
export function isLocalEnvInput(input: string, name?: string): boolean {
  const lowered = input.trim().toLowerCase();
  return lowered === "local" || lowered === "default" || lowered === localEnvTag(name);
}
