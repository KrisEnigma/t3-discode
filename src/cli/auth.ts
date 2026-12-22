import http from "node:http";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { loadMcpConfig } from "../config.js";
import { Logger } from "../logger.js";
import { T3McpClient } from "../mcp/client.js";
import {
  buildAuthorizationUrl,
  discoverOAuthMetadata,
  exchangeAuthorizationCode,
  generateOAuthState,
  generatePkcePair,
  OAuthTokenStore,
  registerOAuthClient,
} from "../mcp/oauth.js";

function extractCodeAndState(rawInput: string): { code?: string; state?: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) return {};
  try {
    const url = new URL(trimmed);
    return {
      code: url.searchParams.get("code") ?? undefined,
      state: url.searchParams.get("state") ?? undefined,
    };
  } catch {
    // Raw authorization code pasted directly
    return { code: trimmed };
  }
}

async function main(): Promise<void> {
  const config = loadMcpConfig();
  const logger = new Logger(config.logLevel);
  const redirectUri = `http://127.0.0.1:${config.oauthCallbackPort}/callback`;

  console.log(`\nDiscovering T3 Code MCP OAuth metadata at ${config.t3McpUrl} ...`);
  const { protectedResource, authServer } = await discoverOAuthMetadata(config.t3McpUrl);

  if (!authServer.registration_endpoint) {
    throw new Error("T3 Code OAuth server does not advertise a registration_endpoint");
  }

  console.log("Registering OAuth 2.1 public client...");
  const { clientId } = await registerOAuthClient(
    authServer.registration_endpoint,
    redirectUri,
    "T3 Discode",
  );

  const { codeVerifier, codeChallenge } = generatePkcePair();
  const expectedState = generateOAuthState();

  const authUrl = buildAuthorizationUrl({
    authorizationEndpoint: authServer.authorization_endpoint,
    clientId,
    redirectUri,
    scope: config.oauthScopes,
    resource: protectedResource.resource ?? config.t3McpUrl,
    state: expectedState,
    codeChallenge,
  });

  // Start temporary loopback listener so local/SSH-forwarded browser callbacks complete automatically
  let resolveCallback!: (result: { code: string; state?: string }) => void;
  const callbackPromise = new Promise<{ code: string; state?: string }>((resolve) => {
    resolveCallback = resolve;
  });

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${config.oauthCallbackPort}`);
    if (reqUrl.pathname !== "/callback") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const code = reqUrl.searchParams.get("code");
    const state = reqUrl.searchParams.get("state") ?? undefined;
    const error = reqUrl.searchParams.get("error");
    if (error || !code) {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end(`Authorization failed: ${error ?? "missing code"}`);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<h2>T3 Discode authorized.</h2><p>You may close this tab and return to the terminal.</p>");
    resolveCallback({ code, state });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.oauthCallbackPort, "127.0.0.1", () => resolve());
  });

  console.log("\n============================================================");
  console.log("Open this URL in your browser to authorize T3 Code access:");
  console.log(`\n${authUrl}\n`);
  console.log("Approve using T3 Connect, an authorized browser, or a pairing code (`t3 auth pairing create`).");
  console.log(`Waiting for callback on ${redirectUri}`);
  console.log("OR if authorizing from another device, paste the final redirect URL (or code) below and press Enter:");
  console.log("============================================================\n");

  const rl = readline.createInterface({ input, output });
  const manualPromise = rl.question("Paste redirect URL or code (optional): ").then((answer) => {
    const parsed = extractCodeAndState(answer);
    if (!parsed.code) throw new Error("No authorization code provided");
    return { code: parsed.code, state: parsed.state };
  });

  let authResult: { code: string; state?: string };
  try {
    authResult = await Promise.race([callbackPromise, manualPromise]);
  } finally {
    rl.close();
    server.close();
  }

  if (authResult.state && authResult.state !== expectedState) {
    throw new Error("OAuth state mismatch — aborting for security.");
  }

  console.log("\nExchanging authorization code for MCP access token...");
  const tokenRes = await exchangeAuthorizationCode({
    tokenEndpoint: authServer.token_endpoint,
    clientId,
    redirectUri,
    code: authResult.code,
    codeVerifier,
    resource: protectedResource.resource ?? config.t3McpUrl,
  });

  const store = new OAuthTokenStore(config.tokenStorePath);
  await store.save({
    mcpUrl: config.t3McpUrl,
    issuer: authServer.issuer,
    tokenEndpoint: authServer.token_endpoint,
    revocationEndpoint: authServer.revocation_endpoint,
    clientId,
    redirectUri,
    accessToken: tokenRes.access_token,
    refreshToken: tokenRes.refresh_token,
    tokenType: tokenRes.token_type ?? "Bearer",
    scope: tokenRes.scope ?? config.oauthScopes,
    expiresAt: tokenRes.expires_in ? Date.now() + tokenRes.expires_in * 1000 : undefined,
    updatedAt: new Date().toISOString(),
  });

  console.log(`Saved OAuth credentials (0600) to ${config.tokenStorePath}`);

  // Smoke-test the live MCP connection right away
  const mcp = new T3McpClient(config.t3McpUrl, () => store.getValidAccessToken(), logger);
  await mcp.initialize();
  const [tools, projects] = await Promise.all([mcp.listTools(), mcp.listProjects()]);
  console.log(`✅ Verified live T3 Code MCP connection: ${tools.length} tools available, ${projects.length} projects discovered.`);
}

main().catch((err) => {
  console.error("OAuth setup failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
