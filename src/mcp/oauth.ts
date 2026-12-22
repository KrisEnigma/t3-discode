import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export interface OAuthProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
  bearer_methods_supported?: string[];
  resource_name?: string;
}

export interface OAuthAuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
  scopes_supported?: string[];
  code_challenge_methods_supported?: string[];
}

export interface StoredOAuthState {
  mcpUrl: string;
  issuer: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  clientId: string;
  redirectUri: string;
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  scope?: string;
  expiresAt?: number; // epoch ms
  updatedAt: string;
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function generateOAuthState(): string {
  return crypto.randomBytes(24).toString("base64url");
}

/**
 * Discovers OAuth protected-resource and authorization-server metadata for a T3 Code MCP URL.
 */
export async function discoverOAuthMetadata(
  mcpUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  protectedResource: OAuthProtectedResourceMetadata;
  authServer: OAuthAuthorizationServerMetadata;
}> {
  const parsed = new URL(mcpUrl);
  const resourceMetaUrl = `${parsed.origin}/.well-known/oauth-protected-resource${parsed.pathname}`;

  const prRes = await fetchImpl(resourceMetaUrl, {
    headers: { Accept: "application/json" },
  });
  if (!prRes.ok) {
    throw new Error(
      `Failed to fetch OAuth protected resource metadata (${prRes.status} ${prRes.statusText})`,
    );
  }
  const protectedResource = (await prRes.json()) as OAuthProtectedResourceMetadata;
  const authServerBase = protectedResource.authorization_servers?.[0] ?? parsed.origin;
  const authMetaUrl = `${authServerBase.replace(/\/$/, "")}/.well-known/oauth-authorization-server`;

  const asRes = await fetchImpl(authMetaUrl, {
    headers: { Accept: "application/json" },
  });
  if (!asRes.ok) {
    throw new Error(
      `Failed to fetch OAuth authorization server metadata (${asRes.status} ${asRes.statusText})`,
    );
  }
  const authServer = (await asRes.json()) as OAuthAuthorizationServerMetadata;
  return { protectedResource, authServer };
}

/**
 * Dynamically registers this Discord client with T3 Code's OAuth 2.1 server.
 */
export async function registerOAuthClient(
  registrationEndpoint: string,
  redirectUri: string,
  clientName = "T3 Discode",
  fetchImpl: typeof fetch = fetch,
): Promise<{ clientId: string }> {
  const res = await fetchImpl(registrationEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OAuth dynamic client registration failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = (await res.json()) as { client_id?: string };
  if (!data.client_id) {
    throw new Error("OAuth registration response did not include client_id");
  }
  return { clientId: data.client_id };
}

export function buildAuthorizationUrl(params: {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  resource: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(params.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", params.scope);
  url.searchParams.set("resource", params.resource);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export interface TokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

export async function exchangeAuthorizationCode(
  params: {
    tokenEndpoint: string;
    clientId: string;
    redirectUri: string;
    code: string;
    codeVerifier: string;
    resource: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    code: params.code,
    code_verifier: params.codeVerifier,
    resource: params.resource,
  });

  const res = await fetchImpl(params.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`OAuth token exchange failed (${res.status}): ${errText.slice(0, 300)}`);
  }
  return (await res.json()) as TokenResponse;
}

export async function refreshAccessToken(
  params: {
    tokenEndpoint: string;
    clientId: string;
    refreshToken: string;
    resource: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: params.clientId,
    refresh_token: params.refreshToken,
    resource: params.resource,
  });

  const res = await fetchImpl(params.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`OAuth token refresh failed (${res.status}): ${errText.slice(0, 300)}`);
  }
  return (await res.json()) as TokenResponse;
}

export class OAuthTokenStore {
  private cached: StoredOAuthState | null = null;

  constructor(
    private readonly filePath: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async load(): Promise<StoredOAuthState | null> {
    if (this.cached) return this.cached;
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as StoredOAuthState;
      if (!parsed.accessToken || !parsed.clientId) return null;
      this.cached = parsed;
      return parsed;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async save(state: StoredOAuthState): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${this.filePath}.tmp.${process.pid}`;
    await fs.writeFile(tmpPath, JSON.stringify(state, null, 2), { mode: 0o600 });
    await fs.chmod(tmpPath, 0o600);
    await fs.rename(tmpPath, this.filePath);
    this.cached = state;
  }

  /**
   * Returns a valid access token, automatically refreshing if close to expiration.
   */
  async getValidAccessToken(): Promise<string> {
    const state = await this.load();
    if (!state) {
      throw new Error(
        "No T3 Code MCP OAuth credentials found. Run `npm run auth` first to pair this Discord client with T3 Code.",
      );
    }

    const now = Date.now();
    const isExpiringSoon = state.expiresAt !== undefined && now >= state.expiresAt - 60_000;

    if (isExpiringSoon) {
      if (!state.refreshToken) {
        throw new Error(
          "T3 Code MCP OAuth token has expired and no refresh token is available. Run `npm run auth` to re-authorize.",
        );
      }
      const refreshed = await refreshAccessToken(
        {
          tokenEndpoint: state.tokenEndpoint,
          clientId: state.clientId,
          refreshToken: state.refreshToken,
          resource: state.mcpUrl,
        },
        this.fetchImpl,
      );
      const updated: StoredOAuthState = {
        ...state,
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token ?? state.refreshToken,
        tokenType: refreshed.token_type ?? state.tokenType,
        scope: refreshed.scope ?? state.scope,
        expiresAt:
          refreshed.expires_in !== undefined ? Date.now() + refreshed.expires_in * 1000 : state.expiresAt,
        updatedAt: new Date().toISOString(),
      };
      await this.save(updated);
      return updated.accessToken;
    }

    return state.accessToken;
  }
}
