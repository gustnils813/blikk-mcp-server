/**
 * Cloudflare Worker entry for the hosted Blikk MCP server.
 *
 *   /mcp                MCP endpoint (Streamable HTTP), requires an OAuth token
 *   /authorize          sign-in page (access code), see src/auth.ts
 *   /oauth/token        token endpoint          } served by
 *   /oauth/register     dynamic registration    } @cloudflare/workers-oauth-provider
 *   /.well-known/...    OAuth discovery         }
 *   /                   status page
 *
 * The OAuth "resource" must be the Worker's own public URL. Because the
 * Deploy to Cloudflare button gives every customer a different URL, the
 * provider is built from the request's origin instead of a hardcoded value.
 */
import { OAuthError, OAuthProvider, insufficientScope, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { accessCodeFingerprint, authHandler, READ_SCOPE, type AuthProps, type Env } from "./auth.js";
import { serverFactory } from "./server.js";

type McpHandler = ReturnType<typeof createMcpHandler>;

let mcpHandler: { key: string; handler: McpHandler } | undefined;

function getMcpHandler(env: Env): McpHandler {
  const key = `${env.BLIKK_API_BASE_URL ?? ""}|${env.BLIKK_APP_ID ?? ""}|${env.BLIKK_APP_SECRET ?? ""}`;
  if (!mcpHandler || mcpHandler.key !== key) {
    const factory = serverFactory({
      appId: env.BLIKK_APP_ID ?? "",
      appSecret: env.BLIKK_APP_SECRET ?? "",
      baseUrl: env.BLIKK_API_BASE_URL
    });
    mcpHandler = { key, handler: createMcpHandler(factory, { onerror: (error) => console.error("MCP error:", error.message) }) };
  }
  return mcpHandler.handler;
}

/** Reached only with a valid access token for this server's /mcp resource. */
const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // The OAuth provider adds the verified token to the context as `auth`
    const { auth, props } = ctx as OAuthResourceContext<AuthProps>;
    if (!auth.scope.includes(READ_SCOPE)) return insufficientScope(auth, [READ_SCOPE]);

    // Signed in with an access code that has since been changed: make the client sign in again
    if (props?.codeFingerprint !== (await accessCodeFingerprint(env.ACCESS_CODE))) {
      const origin = new URL(request.url).origin;
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate": `Bearer realm="OAuth", error="invalid_token", error_description="The access code has changed. Sign in again.", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${READ_SCOPE}"`
        }
      });
    }
    return getMcpHandler(env).fetch(request);
  }
} satisfies ExportedHandler<Env>;

const ONE_DAY = 24 * 60 * 60;
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    if (providers.size >= 8) providers.clear(); // a Worker only ever sees a few hostnames
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcpApiHandler,
      defaultHandler: authHandler,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: [READ_SCOPE, "offline_access"],
      requiredScopes: [READ_SCOPE],
      resourceMetadata: {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        resource_name: "Blikk (read-only)"
      },
      accessTokenTTL: 60 * 60, // 1 hour
      refreshTokenTTL: 30 * ONE_DAY, // signed in for 30 days...
      refreshTokenIdleTTL: 30 * ONE_DAY, // ...counted from the last use
      // A changed ACCESS_CODE also ends every existing sign-in at its next refresh
      tokenExchangeCallback: async ({ grantType, props, env }) => {
        if (grantType !== "refresh_token") return;
        if ((props as AuthProps | undefined)?.codeFingerprint !== (await accessCodeFingerprint(env.ACCESS_CODE))) {
          throw new OAuthError("invalid_grant", { description: "The access code has changed. Sign in again.", statusCode: 400 });
        }
      }
    });
    providers.set(origin, provider);
  }
  return provider;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origin = new URL(request.url).origin.toLowerCase();
    return providerFor(origin).fetch(request, env, ctx);
  }
} satisfies ExportedHandler<Env>;
