# Blikk MCP server

Read-only access to [Blikk](https://www.blikk.se) (projects, time reports, customers, offers, invoices, tasks, materials, planning) for **ChatGPT** and **Claude**, over the Model Context Protocol.

It runs as a **Cloudflare Worker** (free plan is enough) with a simple sign-in: colleagues type a company access code once when they connect. It can also run **locally** over stdio for Claude Desktop, Claude Code or Codex.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YOUR-GITHUB-USER/blikk-mcp-server)

> Replace `YOUR-GITHUB-USER` above with the account the repository lives under. The Deploy button only works for **public** GitHub/GitLab repositories (the code has no secrets in it).

The customer-facing setup guide (Swedish) is in [KOMMA-IGANG.md](KOMMA-IGANG.md).

---

## Tools

All tools are read-only (`readOnlyHint: true`), so ChatGPT doesn't ask for confirmation on each call. Every list tool takes `page`, `page_size` (max 100) and `response_format` (`markdown` or `json`).

| Tool | What it answers | Blikk endpoint | Blikk permission |
|---|---|---|---|
| `blikk_search_projects` | Find projects by text, status, tag, category, dates | `GET /v1/Core/Projects` | Project_Read |
| `blikk_get_project` | One project in full, plus hours per activity | `/v1/Core/Projects/:id`, `/order/:no`, `/:id/TimeCalculation` | Project_Read |
| `blikk_list_time_reports` | Individual time entries with filters | `GET /v1/Core/TimeReports` | Timereport_Read |
| `blikk_summarize_hours` | Totals per project / user / customer / activity / day / week / month, incl. not-yet-invoiced hours | pages through `/v1/Core/TimeReports` (max 3,000 entries) | Timereport_Read |
| `blikk_get_user_day_statistics` | Reported time per person per day (≤ 31 days) | `/v1/Core/TimeReports/UserDayStatistics` | Timereport_Read |
| `blikk_search_contacts` / `blikk_get_contact` | Customers, suppliers, contact persons | `/v1/Core/Contacts` | Contact_Read |
| `blikk_list_invoices` / `blikk_get_invoice` | Customer invoices and rows | `/v1/core/invoices` | Invoice_Read |
| `blikk_list_offers` | Offers/quotes | `/v1/Core/Offers` | Offer_Read |
| `blikk_list_opportunities` | Sales pipeline | `/v1/Core/Opportunities` | Opportunity_Read |
| `blikk_list_tasks` | Tasks from task boards | `/v1/Core/Tasks` | Task_Read |
| `blikk_list_material_reports` | Material used on projects | `/v1/Core/MaterialReports` | MaterialReport_Read |
| `blikk_get_resource_planning` | Planned time per person or project | `/v1/Core/Planning/GetPlanningSummaries/*` | Planning_Read |
| `blikk_list_supplier_invoices` | Supplier invoices | `/v1/Core/SupplierInvoices` | SupplierInvoice_Read |
| `blikk_list_users` | People and their IDs | `/v1/Admin/Users` | (admin read) |
| `blikk_search_articles` | Article register and prices | `/v1/admin/articles` | (admin read) |
| `blikk_list_reference_data` | Statuses, tags, categories, activities, departments, cost centers, time codes, units, VAT codes… | `/v1/Admin/*` | (admin read) |

If a permission is missing, that tool returns a message naming the permission (Blikk's 403 says which one); the other tools keep working.

## How it works

```
ChatGPT / Claude ──OAuth──▶ Cloudflare Worker ──Bearer token──▶ publicapi.blikk.com
                   (/mcp)     • sign-in page (/authorize)        (token from app ID + secret,
                              • OAuth tokens in KV                 cached, ≤ 4 req/s)
                              • MCP tools
```

- **Blikk credentials** (`BLIKK_APP_ID`, `BLIKK_APP_SECRET`) are Cloudflare secrets in the customer's own account. They are never sent to ChatGPT/Claude or shown anywhere.
- **Sign-in:** OAuth 2.1 (`@cloudflare/workers-oauth-provider`) with dynamic client registration and Client ID Metadata Documents, which is what ChatGPT and Claude use. The consent page asks for `ACCESS_CODE`. Wrong codes are slowed down.
- **Sessions** last 30 days from last use (refresh tokens), so people don't have to sign in again.
- **Changing `ACCESS_CODE` signs everyone out** immediately (tokens carry a fingerprint of the code), so rotating the code is how you revoke access.
- **Nothing from Blikk is stored.** KV only holds OAuth clients and hashed tokens.
- The OAuth resource URL is taken from the request's origin, so the same code works on any `*.workers.dev` URL or custom domain without configuration.

### IP allowlist

Cloudflare Workers don't have a fixed outbound IP. The Blikk API application must therefore **allow all IP addresses**. If Blikk requires a fixed IP, the tools can run on a small VPS with a fixed IP instead; that needs a Node HTTP entry with its own sign-in, which this repo doesn't include yet.

---

## Deploy

### Option A: Deploy to Cloudflare button (customer clicks)

1. Push this folder to a **public** GitHub repository and fix the button URL at the top of this README.
2. The customer follows [KOMMA-IGANG.md](KOMMA-IGANG.md): creates a free Cloudflare account, clicks the button, and fills in `BLIKK_APP_ID`, `BLIKK_APP_SECRET` and `ACCESS_CODE`. Cloudflare copies the repo into their GitHub, creates the KV namespace and deploys.

### Option B: deploy from a terminal (e.g. on a call with the customer)

```bash
npm install
npx wrangler login                    # signs in to the customer's Cloudflare account
npx wrangler deploy                   # creates the KV namespace and the Worker
npx wrangler secret put BLIKK_APP_ID     # the customer types/pastes each value
npx wrangler secret put BLIKK_APP_SECRET
npx wrangler secret put ACCESS_CODE
```

Open the Worker URL (`https://blikk-mcp-server.<account>.workers.dev`): the status page shows the connector URL and whether any secret is missing.

## Connect

**ChatGPT** (workspace admin must allow *Create custom MCP servers*): chatgpt.com/plugins → **Add** → **Create custom MCP server** → URL `https://<worker>/mcp`, authentication **OAuth** (leave client ID/secret empty) → sign in with the access code.

**Claude** (Pro/Max: Settings → Connectors; Team/Enterprise: an Owner adds it under Organization settings → Connectors) → **Add custom connector** → `https://<worker>/mcp` → sign in with the access code.

## Run locally (stdio)

```bash
npm install && npm run build
```

Claude Desktop (`claude_desktop_config.json`) or any client that launches local servers:

```json
{
  "mcpServers": {
    "blikk": {
      "command": "node",
      "args": ["C:\\path\\to\\blikk-mcp-server\\dist\\stdio.js"],
      "env": { "BLIKK_APP_ID": "…", "BLIKK_APP_SECRET": "…" }
    }
  }
}
```

Claude Code: `claude mcp add blikk -e BLIKK_APP_ID=… -e BLIKK_APP_SECRET=… -- node /path/to/dist/stdio.js`

Locally the requests come from your own IP, so it must be allowed in the Blikk API application.

---

## Development and tests

```bash
npm install
npm run typecheck                 # Worker + Node builds
npm run mock                      # fake Blikk API on http://127.0.0.1:8790 (separate terminal)
npm run smoke                     # every tool over stdio against the mock (or real Blikk via env vars)

cp .dev.vars.example .dev.vars    # set BLIKK_APP_ID=test, BLIKK_APP_SECRET=secret, ACCESS_CODE=…,
                                  # BLIKK_API_BASE_URL=http://127.0.0.1:8790
npx wrangler dev                  # Worker on http://127.0.0.1:8787
npx tsx scripts/oauth-e2e.ts      # discovery → registration → access code → tokens → MCP → refresh
```

`npm run smoke` against **real** Blikk: `BLIKK_API_BASE_URL=https://publicapi.blikk.com BLIKK_APP_ID=… BLIKK_APP_SECRET=… npx tsx scripts/smoke.ts` (mock-only assertions are skipped).

`evaluations/mock-evaluation.xml` has 10 multi-step questions with verified answers against the mock, for the mcp-builder evaluation script. Write a new set from the customer's own historical data once it's live.

### To verify on the first live run

Built from Blikk's public docs (publicapidocs.blikk.com) and tested against a mock. These details are assumptions and worth checking against real data:

- Created/updated date filter names on **Offers** and **Opportunities** (`filter.createdDateFrom` etc., same as Projects).
- Parameter names on **resource planning** (`fromDate`, `toDate`, `groupBy`, `userId` / `projectId`) and the shape of its response (shown as raw JSON).
- Allowed values for `contact_type`, `offer_state` and `opportunity_state` (passed through as text).
- Field names on **supplier invoices**, **users** and **articles** (the markdown view falls back to raw JSON for unknown shapes; `response_format: "json"` always returns everything).
