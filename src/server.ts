/**
 * The MCP server factory, shared by the Cloudflare Worker (src/worker.ts) and
 * the local stdio entry (src/stdio.ts).
 */
import { McpServer } from "@modelcontextprotocol/server";
import { BlikkClient, type BlikkConfig } from "./blikk.js";
import { registerAdminTools } from "./tools/admin.js";
import { registerProjectTools } from "./tools/projects.js";
import { registerSalesTools } from "./tools/sales.js";
import { registerTimeTools } from "./tools/time.js";
import { registerWorkTools } from "./tools/work.js";

export const SERVER_NAME = "blikk-mcp-server";
export const SERVER_VERSION = "1.0.0";

const INSTRUCTIONS = `Read-only access to Blikk, a Swedish project, time reporting and invoicing system.
- Names to IDs: use blikk_list_users, blikk_search_projects, blikk_search_contacts or blikk_list_reference_data first, then filter other tools by ID.
- Totals of hours: use blikk_summarize_hours (it adds up every page). Individual entries: blikk_list_time_reports.
- Dates are YYYY-MM-DD. Amounts are in SEK.
- This server cannot change anything in Blikk.`;

/** Returns a function that builds a fresh McpServer; the Blikk client is created lazily per tool call. */
export function serverFactory(config: BlikkConfig): () => McpServer {
  // One client per configuration; it holds no per-request state (tokens are cached at module scope)
  let blikk: BlikkClient | undefined;
  const client = () => (blikk ??= new BlikkClient(config));

  return () => {
    const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
    registerProjectTools(server, client);
    registerTimeTools(server, client);
    registerSalesTools(server, client);
    registerWorkTools(server, client);
    registerAdminTools(server, client);
    return server;
  };
}
