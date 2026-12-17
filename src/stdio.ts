#!/usr/bin/env node
/**
 * Local entry: runs the Blikk MCP server over stdio for Claude Desktop, Claude Code,
 * Codex or any other client that starts local MCP servers.
 *
 *   BLIKK_APP_ID=... BLIKK_APP_SECRET=... node dist/stdio.js
 *
 * Nothing may be written to stdout except the protocol: log with console.error.
 */
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { serverFactory, SERVER_NAME } from "./server.js";

const appId = process.env.BLIKK_APP_ID ?? "";
const appSecret = process.env.BLIKK_APP_SECRET ?? "";

if (!appId || !appSecret) {
  console.error(`${SERVER_NAME}: BLIKK_APP_ID and BLIKK_APP_SECRET must be set (tools will return an error until they are).`);
}

serveStdio(serverFactory({ appId, appSecret, baseUrl: process.env.BLIKK_API_BASE_URL }));
console.error(`${SERVER_NAME} running on stdio`);
