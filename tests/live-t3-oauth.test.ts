import { describe, expect, it } from "vitest";
import {
  buildAuthorizationUrl,
  discoverOAuthMetadata,
  generateOAuthState,
  generatePkcePair,
  registerOAuthClient,
} from "../src/mcp/oauth.js";

const reachable = await fetch("http://127.0.0.1:3773/.well-known/oauth-protected-resource/mcp", {
  signal: AbortSignal.timeout(3000),
}).then(
  (res) => res.ok,
  () => false,
);

// Needs a T3 Code server on this machine; skipped when there is none.
describe.skipIf(!reachable)("Live T3 Code OAuth 2.1 Discovery & DCR (127.0.0.1:3773)", () => {
  it("discovers OAuth metadata and registers a public PKCE client against the live local T3 Code server", async () => {
    const mcpUrl = "http://127.0.0.1:3773/mcp";
    const { protectedResource, authServer } = await discoverOAuthMetadata(mcpUrl);

    expect(protectedResource.resource).toBe(mcpUrl);
    expect(protectedResource.scopes_supported).toContain("orchestration:read");
    expect(protectedResource.scopes_supported).toContain("orchestration:operate");

    expect(authServer.authorization_endpoint).toContain("/oauth/mcp/authorize");
    expect(authServer.token_endpoint).toContain("/oauth/mcp/token");
    expect(authServer.registration_endpoint).toContain("/oauth/mcp/register");
    expect(authServer.code_challenge_methods_supported).toContain("S256");

    const redirectUri = "http://127.0.0.1:38491/callback";
    const { clientId } = await registerOAuthClient(
      authServer.registration_endpoint!,
      redirectUri,
      "T3 Discode Integration Test",
    );
    expect(clientId.length).toBeGreaterThan(5);

    const pkce = generatePkcePair();
    const state = generateOAuthState();
    const authUrl = buildAuthorizationUrl({
      authorizationEndpoint: authServer.authorization_endpoint,
      clientId,
      redirectUri,
      scope: "orchestration:read orchestration:operate",
      resource: protectedResource.resource,
      state,
      codeChallenge: pkce.codeChallenge,
    });
    expect(authUrl).toContain("code_challenge_method=S256");
    expect(authUrl).toContain(`client_id=${encodeURIComponent(clientId)}`);
  });
});
