/**
 * Blikk public API client.
 *
 * Docs: https://publicapidocs.blikk.com
 * - Auth: POST /v1/Auth/Token with Basic base64(appId:secret) -> { accessToken, expires }
 * - Every other call: Authorization: Bearer <accessToken>
 * - Rate limit: 4 requests/second per token (429 with waitInSeconds + Retry-After)
 * - Lists: page (required, from 1), pageSize (1-100), envelope "generic.pagedlist"
 *
 * Uses only web-standard APIs (fetch, btoa, AbortSignal), so it runs on
 * Cloudflare Workers and on Node 20+.
 */

export const DEFAULT_BLIKK_BASE_URL = "https://publicapi.blikk.com";

export interface BlikkConfig {
  appId: string;
  appSecret: string;
  baseUrl?: string;
}

export interface PagedList<T = Record<string, unknown>> {
  page: number;
  pageSize: number;
  itemCount: number;
  totalItemCount: number;
  totalPages: number;
  items: T[];
}

export type QueryValue = string | number | boolean | undefined | null | Array<string | number>;
export type Query = Record<string, QueryValue>;

/** An error from Blikk, with a message written for the model (and the person) to act on. */
export class BlikkApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "BlikkApiError";
  }
}

const REQUEST_TIMEOUT_MS = 30_000;
const MIN_INTERVAL_MS = 260; // a little under 4 requests/second
const MAX_429_RETRIES = 3;
const TOKEN_REFRESH_MARGIN_MS = 2 * 60_000;

// ---- Module-scope state, shared by every request served by this isolate/process ----

const tokenCache = new Map<string, { token: string; expiresAt: number }>();
const tokenInflight = new Map<string, Promise<string>>();
let nextSlotAt = 0;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Spaces requests out so one isolate stays under Blikk's 4 requests/second. */
async function throttle(): Promise<void> {
  const now = Date.now();
  const startAt = Math.max(now, nextSlotAt);
  nextSlotAt = startAt + MIN_INTERVAL_MS;
  if (startAt > now) await sleep(startAt - now);
}

/** Blikk returns "2026-12-17 08:49:24 +00:00"; turn it into epoch ms. */
export function parseBlikkTimestamp(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const iso = value.trim().replace(" ", "T").replace(/\s+([+-]\d{2}:?\d{2})$/, "$1");
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

export function buildQuery(query: Query): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      params.set(key, value.join(","));
    } else {
      params.set(key, String(value));
    }
  }
  return params;
}

function combineSignals(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const body = (await response.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Turns a failed Blikk response into a message that says how to recover. */
async function toApiError(response: Response): Promise<BlikkApiError> {
  const body = await readJson(response);
  const blikkMessage = typeof body.message === "string" ? body.message : "";
  const status = response.status;

  switch (status) {
    case 400: {
      const modelState = body.modelState ? ` Details: ${JSON.stringify(body.modelState)}` : "";
      return new BlikkApiError(
        status,
        `Blikk rejected the request (400): ${blikkMessage || "invalid parameters"}.${modelState} Check the filter values and date formats (YYYY-MM-DD).`
      );
    }
    case 401:
      return new BlikkApiError(
        status,
        "Blikk rejected the API credentials (401). The BLIKK_APP_ID / BLIKK_APP_SECRET secrets are wrong or the API application was removed. An administrator needs to update the secrets."
      );
    case 403: {
      if (body.ipAddressAllowed === false) {
        return new BlikkApiError(
          status,
          "Blikk blocked this request because the server's IP address is not on the API application's allowlist (403). An administrator must allow all IP addresses for this API application in Blikk (Integrations > API applications), or host the server on a fixed IP."
        );
      }
      const missing = Array.isArray(body.permissionsRequired) ? body.permissionsRequired.join(", ") : "";
      return new BlikkApiError(
        status,
        missing
          ? `The Blikk API application lacks the permission(s) ${missing} (403). Ask the Blikk administrator to tick them under Integrations > API applications. Other tools may still work.`
          : `Blikk denied access (403): ${blikkMessage || "missing permission"}. The API application probably lacks a read permission for this area.`
      );
    }
    case 404:
      return new BlikkApiError(status, "Not found in Blikk (404). Check the ID; use a search or list tool to find valid IDs.");
    case 429:
      return new BlikkApiError(status, "Blikk's rate limit was hit repeatedly (429). Wait a few seconds and try again with fewer or smaller requests.");
    default: {
      const requestId = typeof body.requestId === "string" ? ` (Blikk requestId ${body.requestId})` : "";
      return new BlikkApiError(
        status,
        `Blikk returned HTTP ${status}${requestId}: ${blikkMessage || "unexpected error"}. Try again later; if it persists, contact Blikk support with the requestId.`
      );
    }
  }
}

export class BlikkClient {
  private readonly baseUrl: string;
  private readonly cacheKey: string;

  constructor(private readonly config: BlikkConfig) {
    if (!config.appId || !config.appSecret) {
      throw new BlikkApiError(
        0,
        "The server is missing its Blikk credentials. An administrator must set BLIKK_APP_ID and BLIKK_APP_SECRET."
      );
    }
    this.baseUrl = (config.baseUrl || DEFAULT_BLIKK_BASE_URL).replace(/\/+$/, "");
    this.cacheKey = `${this.baseUrl}|${config.appId}`;
  }

  /** Returns a valid access token, fetching a new one shortly before the old one expires. */
  private async getToken(signal?: AbortSignal): Promise<string> {
    const cached = tokenCache.get(this.cacheKey);
    if (cached && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) {
      return cached.token;
    }
    const pending = tokenInflight.get(this.cacheKey);
    if (pending) return pending;

    const promise = this.fetchToken(signal).finally(() => tokenInflight.delete(this.cacheKey));
    tokenInflight.set(this.cacheKey, promise);
    return promise;
  }

  private async fetchToken(signal?: AbortSignal): Promise<string> {
    await throttle();
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/Auth/Token`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${this.config.appId}:${this.config.appSecret}`)}`,
          Accept: "application/json"
        },
        signal: combineSignals(signal)
      });
    } catch (error) {
      throw this.networkError(error);
    }
    if (!response.ok) {
      // Real Blikk answers wrong or malformed credentials on the token endpoint with
      // 400 "Invalid authentication scheme and/or value." rather than 401.
      if (response.status === 400 || response.status === 401) {
        throw new BlikkApiError(
          401,
          "Blikk rejected the API credentials when signing in. The BLIKK_APP_ID / BLIKK_APP_SECRET secrets are wrong (check for extra spaces or a mixed-up ID and secret) or the API application was removed. An administrator needs to update the secrets in Cloudflare."
        );
      }
      throw await toApiError(response);
    }

    const body = await readJson(response);
    const token = typeof body.accessToken === "string" ? body.accessToken : "";
    if (!token) throw new BlikkApiError(502, "Blikk's token endpoint answered without an accessToken. Try again later.");

    // Fall back to 50 minutes if the expiry can't be read
    const expiresAt = parseBlikkTimestamp(body.expires) ?? Date.now() + 50 * 60_000;
    tokenCache.set(this.cacheKey, { token, expiresAt });
    return token;
  }

  private networkError(error: unknown): BlikkApiError {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      return new BlikkApiError(504, "Blikk did not respond within 30 seconds. Try again, or narrow the query (shorter date range, smaller page_size).");
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      return new BlikkApiError(499, "The request was cancelled.");
    }
    const detail = error instanceof Error ? error.message : String(error);
    return new BlikkApiError(502, `Could not reach Blikk (${detail}). Try again shortly.`);
  }

  /** GET a Blikk endpoint and return the parsed JSON. Retries once on an expired token and on 429. */
  async get<T = Record<string, unknown>>(path: string, query: Query = {}, signal?: AbortSignal): Promise<T> {
    const params = buildQuery(query);
    const url = `${this.baseUrl}${path}${params.size ? `?${params}` : ""}`;

    let retried401 = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.getToken(signal);
      await throttle();
      let response: Response;
      try {
        response = await fetch(url, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          signal: combineSignals(signal)
        });
      } catch (error) {
        throw this.networkError(error);
      }

      if (response.ok) return (await response.json()) as T;

      if (response.status === 401 && !retried401) {
        // Token expired or was revoked: drop it and try once with a new one
        tokenCache.delete(this.cacheKey);
        retried401 = true;
        continue;
      }
      if (response.status === 429 && attempt < MAX_429_RETRIES) {
        const body = await readJson(response);
        const waitSeconds = Number(body.waitInSeconds ?? response.headers.get("Retry-After") ?? 1);
        await sleep(Math.min(Math.max(waitSeconds, 0.5), 10) * 1000);
        continue;
      }
      throw await toApiError(response);
    }
  }

  /** GET one page of a paged Blikk list. */
  async getPage<T = Record<string, unknown>>(
    path: string,
    query: Query,
    page: number,
    pageSize: number,
    signal?: AbortSignal
  ): Promise<PagedList<T>> {
    const raw = await this.get<Partial<PagedList<T>>>(path, { ...query, page, pageSize }, signal);
    const items = Array.isArray(raw.items) ? raw.items : [];
    return {
      page: raw.page ?? page,
      pageSize: raw.pageSize ?? pageSize,
      itemCount: raw.itemCount ?? items.length,
      totalItemCount: raw.totalItemCount ?? items.length,
      totalPages: raw.totalPages ?? 1,
      items
    };
  }

  /**
   * Walks the pages of a list until done or until maxItems is reached.
   * Returns the items and whether the list was cut short.
   */
  async getAll<T = Record<string, unknown>>(
    path: string,
    query: Query,
    maxItems: number,
    signal?: AbortSignal
  ): Promise<{ items: T[]; totalItemCount: number; truncated: boolean }> {
    const items: T[] = [];
    let totalItemCount = 0;
    for (let page = 1; ; page++) {
      const result = await this.getPage<T>(path, query, page, 100, signal);
      totalItemCount = result.totalItemCount;
      items.push(...result.items);
      if (items.length >= maxItems) {
        return { items: items.slice(0, maxItems), totalItemCount, truncated: totalItemCount > maxItems };
      }
      if (page >= result.totalPages || result.items.length === 0) {
        return { items, totalItemCount, truncated: false };
      }
    }
  }
}
