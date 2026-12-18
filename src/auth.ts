/**
 * Sign-in for the hosted server.
 *
 * ChatGPT and Claude connect over OAuth. When a user adds the connector, their
 * browser opens /authorize here: they type the company's access code (the
 * ACCESS_CODE secret) and click Allow. The OAuth library then issues tokens,
 * with refresh tokens so people stay signed in.
 */
import {
  AuthorizationError,
  CimdFetchError,
  type ConsentDescription,
  type OAuthHelpers
} from "@cloudflare/workers-oauth-provider";

export interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  BLIKK_APP_ID?: string;
  BLIKK_APP_SECRET?: string;
  ACCESS_CODE?: string;
  BLIKK_API_BASE_URL?: string;
}

export const READ_SCOPE = "blikk:read";
const MIN_ACCESS_CODE_LENGTH = 12;

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Compares two strings in constant time by comparing their SHA-256 digests. */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b))
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

/**
 * A short fingerprint of the current access code, stored with each sign-in.
 * When the administrator changes ACCESS_CODE, existing sign-ins stop working.
 */
export async function accessCodeFingerprint(code: string | undefined): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`blikk-mcp:${code ?? ""}`));
  return [...new Uint8Array(digest).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface AuthProps {
  login: "access-code";
  codeFingerprint: string;
}

function page(title: string, body: string, status = 200, headers = new Headers()): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(
    `<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #f6f5f2; color: #1d1d1b; margin: 0; }
  main { max-width: 460px; margin: 8vh auto; background: #fff; border-radius: 12px; padding: 28px 32px; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  h1 { font-size: 1.35rem; margin: 0 0 12px; }
  p { line-height: 1.5; }
  .muted { color: #666; font-size: .92rem; }
  .warn { background: #fff4e5; border-left: 3px solid #e8a33d; padding: 8px 12px; }
  .error { background: #fdecec; border-left: 3px solid #d64545; padding: 8px 12px; }
  label { display: block; font-weight: 600; margin: 18px 0 6px; }
  input[type=password] { width: 100%; box-sizing: border-box; padding: 10px 12px; font-size: 1rem; border: 1px solid #ccc; border-radius: 8px; }
  .buttons { display: flex; gap: 10px; margin-top: 20px; }
  button { padding: 10px 18px; font-size: 1rem; border-radius: 8px; border: 1px solid #1d1d1b; cursor: pointer; }
  button.primary { background: #1d1d1b; color: #fff; }
  button.secondary { background: #fff; color: #1d1d1b; }
  code { background: #f0efeb; padding: 2px 6px; border-radius: 4px; word-break: break-all; }
</style>
</head>
<body><main>${body}</main></body>
</html>`,
    { status, headers }
  );
}

function consentPage(details: ConsentDescription, handle: string, headers?: Headers): Response {
  const name = escape(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escape(details.clientDomain)}</strong>.`
    : "This app registered itself; its name is not verified.";
  return page(
    `Connect ${details.clientName} to Blikk`,
    `<h1>Connect ${name} to Blikk</h1>
<p>${origin} Access will be sent to <strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? '<p class="warn">This sends access to an app on your computer. Continue only if you just started connecting from it.</p>' : ""}
<p class="muted">The app gets <strong>read-only</strong> access to Blikk: projects, time reports, customers, offers and invoices. It cannot change anything.</p>
<form method="post" action="/authorize">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <label for="code">Access code</label>
  <input type="password" id="code" name="access_code" autocomplete="current-password" autofocus>
  <p class="muted">Ask your Blikk administrator for the code.</p>
  <div class="buttons">
    <button class="primary" name="decision" value="approve">Allow</button>
    <button class="secondary" name="decision" value="deny">Deny</button>
  </div>
</form>
<script>
  // A second submit (double click, or Enter then click) would arrive after the first has used up
  // the sign-in and show "not started in this browser" over the successful one.
  document.querySelector("form").addEventListener("submit", (event) => {
    const form = event.currentTarget;
    if (form.dataset.sent) return event.preventDefault();
    form.dataset.sent = "1";
  });
</script>`,
    200,
    headers
  );
}

function landingPage(request: Request, env: Env): Response {
  const origin = new URL(request.url).origin;
  const missing = [
    !env.BLIKK_APP_ID && "BLIKK_APP_ID",
    !env.BLIKK_APP_SECRET && "BLIKK_APP_SECRET",
    (!env.ACCESS_CODE || env.ACCESS_CODE.length < MIN_ACCESS_CODE_LENGTH) && "ACCESS_CODE (at least 12 characters)"
  ].filter(Boolean) as string[];
  return page(
    "Blikk MCP server",
    `<h1>Blikk MCP server</h1>
<p>This server gives ChatGPT and Claude read-only access to Blikk.</p>
<p>Connector URL:<br><code>${escape(origin)}/mcp</code></p>
${
  missing.length
    ? `<p class="error">Setup is not finished. Missing secrets: ${missing.map(escape).join(", ")}. Add them in the Cloudflare dashboard under this Worker's Settings → Variables and Secrets.</p>`
    : '<p class="muted">Setup looks complete. Add the connector URL in ChatGPT or Claude and sign in with the access code.</p>'
}`
  );
}

async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;

  if (!env.ACCESS_CODE || env.ACCESS_CODE.length < MIN_ACCESS_CODE_LENGTH) {
    return page(
      "Setup not finished",
      `<h1>Setup not finished</h1><p class="error">The administrator has not set an ACCESS_CODE of at least ${MIN_ACCESS_CODE_LENGTH} characters yet, so nobody can sign in.</p>`,
      503
    );
  }

  if (request.method === "GET") {
    const authRequest = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(authRequest);
    const consent = await oauth.beginConsent(authRequest);
    return consentPage(details, consent.handle, consent.headers);
  }

  if (request.method === "POST") {
    const form = await request.formData();
    const handle = String(form.get("handle") ?? "");

    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }

    const code = String(form.get("access_code") ?? "");
    if (!(await safeEqual(code, env.ACCESS_CODE)) ) {
      await sleep(1500); // slows down guessing
      return page(
        "Wrong access code",
        `<h1>Wrong access code</h1><p class="error">That code is not correct.</p><p><a href="javascript:history.back()">Go back</a> and try again. Ask your Blikk administrator if you don't have the code.</p>`,
        401
      );
    }

    const approved = await oauth.approveConsent(request, handle);
    const scope = [...new Set([...approved.request.scope, READ_SCOPE])];
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: "access-code",
      metadata: { login: "access-code", at: new Date().toISOString() },
      scope,
      props: { login: "access-code", codeFingerprint: await accessCodeFingerprint(env.ACCESS_CODE) } satisfies AuthProps
    });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  }

  return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
}

/** Everything that is not the MCP endpoint itself: the landing page and the sign-in page. */
export const authHandler: ExportedHandler<Env> = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/authorize") return await handleAuthorize(request, env);
      if (pathname === "/" && request.method === "GET") return landingPage(request, env);
      return new Response("Not found", { status: 404 });
    } catch (error) {
      if (error instanceof AuthorizationError && error.redirectTo) {
        return Response.redirect(error.redirectTo, 302);
      }
      if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
        const message = error instanceof AuthorizationError ? error.description : "This app could not be verified.";
        return page(
          "Could not connect",
          `<h1>Could not connect</h1><p class="error">${escape(message || "The sign-in request was not valid.")}</p>
<p>To try again:</p>
<ol>
  <li>Close this window.</li>
  <li>In ChatGPT or Claude, click <strong>Connect</strong> on the Blikk connector again.</li>
  <li>Type the access code and click <strong>Allow</strong> once, within 10 minutes.</li>
</ol>
<p class="muted">This page appears when the sign-in page was opened more than 10 minutes ago, Allow was clicked twice, or the page was finished in a different browser or window than it was opened in. If it keeps happening in the ChatGPT desktop app, connect from chatgpt.com in a normal browser instead.</p>`,
          400
        );
      }
      throw error;
    }
  }
};
