/**
 * End-to-end test of the hosted Worker: OAuth discovery, dynamic registration,
 * the access-code sign-in page, token exchange, refresh, and MCP calls with the token.
 *
 *   npm run mock                      # fake Blikk API on :8790
 *   npx wrangler dev                  # Worker on :8787, with .dev.vars pointing at the mock
 *   npx tsx scripts/oauth-e2e.ts      # this script
 */
import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const BASE = process.env.WORKER_URL ?? "http://127.0.0.1:8787";
const ACCESS_CODE = process.env.ACCESS_CODE ?? "correct-horse-battery";
const REDIRECT = "http://127.0.0.1:9999/callback";
const b64url = (buf: Buffer) => buf.toString("base64url");

// 1. Unauthenticated MCP request -> 401 pointing at the resource metadata
const unauth = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
assert.equal(unauth.status, 401);
const challenge = unauth.headers.get("www-authenticate") ?? "";
assert.match(challenge, /resource_metadata=/);
console.error("✓ 401 challenge:", challenge);

// 2. Discovery
const resourceMeta = (await (await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource: string; authorization_servers: string[]; scopes_supported: string[] };
assert.equal(resourceMeta.resource, `${BASE}/mcp`);
const asMeta = (await (await fetch(`${resourceMeta.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
assert.ok(asMeta.registration_endpoint, "DCR should be enabled");
console.error("✓ discovery: scopes", resourceMeta.scopes_supported, "AS scopes", asMeta.scopes_supported);

// 3. Dynamic client registration (what ChatGPT and Claude do)
const registration = (await (
  await fetch(String(asMeta.registration_endpoint), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "E2E Test Client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] })
  })
).json()) as { client_id: string };
assert.ok(registration.client_id);
console.error("✓ registered client", registration.client_id);

// 4. Authorization request -> consent page with access code field
const verifier = b64url(randomBytes(32));
const authorizeUrl = new URL(String(asMeta.authorization_endpoint));
authorizeUrl.search = new URLSearchParams({
  response_type: "code",
  client_id: registration.client_id,
  redirect_uri: REDIRECT,
  state: "xyz",
  scope: "blikk:read offline_access",
  code_challenge: b64url(createHash("sha256").update(verifier).digest()),
  code_challenge_method: "S256",
  resource: `${BASE}/mcp`
}).toString();
const consent = await fetch(authorizeUrl, { redirect: "manual" });
const html = await consent.text();
assert.equal(consent.status, 200, html.slice(0, 300));
assert.match(html, /Access code/);
assert.match(html, /E2E Test Client/);
const handle = html.match(/name="handle" value="([^"]+)"/)?.[1];
assert.ok(handle, "consent page should carry a handle");
const cookie = consent.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
console.error("✓ consent page shown");

const post = (fields: Record<string, string>) =>
  fetch(`${BASE}/authorize`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie }, body: new URLSearchParams(fields) });

// 5. Wrong code is refused, and the handle still works afterwards
const wrong = await post({ handle, decision: "approve", access_code: "wrong-code-123" });
assert.equal(wrong.status, 401);
console.error("✓ wrong access code refused");

// 6. Right code -> redirect with an authorization code
const ok = await post({ handle, decision: "approve", access_code: ACCESS_CODE });
assert.equal(ok.status, 302, await ok.text());
const location = new URL(ok.headers.get("location")!);
assert.equal(location.searchParams.get("state"), "xyz");
const code = location.searchParams.get("code");
assert.ok(code, `expected a code in ${location}`);
console.error("✓ approved, redirected to", `${location.origin}${location.pathname}`);

// 7. Token exchange
const tokenResponse = await fetch(String(asMeta.token_endpoint), {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: registration.client_id, code_verifier: verifier, resource: `${BASE}/mcp` })
});
const tokens = (await tokenResponse.json()) as { access_token: string; refresh_token?: string; scope?: string; expires_in?: number };
assert.ok(tokens.access_token, JSON.stringify(tokens));
assert.ok(tokens.refresh_token, "a refresh token should be issued so ChatGPT stays signed in");
console.error("✓ tokens issued; scope:", tokens.scope, "expires_in:", tokens.expires_in);

// 8. MCP over Streamable HTTP with the token
const client = new Client({ name: "e2e", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } } }));
const { tools } = await client.listTools();
assert.equal(tools.length, 18);
const result = await client.callTool({ name: "blikk_summarize_hours", arguments: { from: "2026-11-01", to: "2026-11-30", group_by: "user" } });
assert.ok(!result.isError, JSON.stringify(result.content));
console.error("✓ MCP over HTTP:", tools.length, "tools;", ((result.content as { text: string }[])[0]?.text ?? "").split("\n")[2]);
await client.close();

// 9. Refresh token works
const refreshed = (await (
  await fetch(String(asMeta.token_endpoint), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token!, client_id: registration.client_id, resource: `${BASE}/mcp` })
  })
).json()) as { access_token?: string };
assert.ok(refreshed.access_token, JSON.stringify(refreshed));
console.error("✓ refresh token exchange");

// 10. A made-up token is refused
const bogus = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", Authorization: "Bearer not-a-real-token" }, body: "{}" });
assert.equal(bogus.status, 401);
console.error("✓ invalid token refused\n\nOAuth end-to-end test passed");

// Saved so a follow-up check can confirm that changing ACCESS_CODE signs everyone out
if (process.env.SAVE_TOKENS) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.env.SAVE_TOKENS, JSON.stringify({ access_token: refreshed.access_token, refresh_token: tokens.refresh_token, client_id: registration.client_id, token_endpoint: asMeta.token_endpoint }));
}
