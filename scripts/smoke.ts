/**
 * Self-check: starts the built server over stdio, calls every tool, and exits non-zero on any failure.
 *
 *   npm run mock          # in one terminal (fake Blikk API), or point at real Blikk with real credentials
 *   npm run smoke         # builds, then runs this
 *
 * Defaults to the mock (BLIKK_API_BASE_URL=http://127.0.0.1:8790, test/secret).
 */
import { strict as assert } from "node:assert";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const env = {
  ...getDefaultEnvironment(),
  BLIKK_API_BASE_URL: process.env.BLIKK_API_BASE_URL ?? "http://127.0.0.1:8790",
  BLIKK_APP_ID: process.env.BLIKK_APP_ID ?? "test",
  BLIKK_APP_SECRET: process.env.BLIKK_APP_SECRET ?? "secret"
};
const usingMock = env.BLIKK_API_BASE_URL.includes("127.0.0.1:8790");

const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/stdio.js"], env }));

const EXPECTED_TOOLS = [
  "blikk_get_contact",
  "blikk_get_invoice",
  "blikk_get_project",
  "blikk_get_resource_planning",
  "blikk_get_user_day_statistics",
  "blikk_list_invoices",
  "blikk_list_material_reports",
  "blikk_list_offers",
  "blikk_list_opportunities",
  "blikk_list_reference_data",
  "blikk_list_supplier_invoices",
  "blikk_list_tasks",
  "blikk_list_time_reports",
  "blikk_list_users",
  "blikk_search_articles",
  "blikk_search_contacts",
  "blikk_search_projects",
  "blikk_summarize_hours"
];

const { tools } = await client.listTools();
assert.deepEqual(tools.map((tool) => tool.name).sort(), EXPECTED_TOOLS);
for (const tool of tools) {
  assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} must be marked read-only`);
  assert.ok(tool.description && tool.description.length > 40, `${tool.name} needs a real description`);
}

type Content = { type: string; text?: string }[];
const textOf = (result: { content?: unknown }) => ((result.content as Content) ?? []).map((c) => c.text ?? "").join("\n");

async function call(name: string, args: Record<string, unknown>, expectError = false) {
  const result = await client.callTool({ name, arguments: args });
  const text = textOf(result);
  if (expectError) assert.equal(result.isError, true, `${name} should fail: ${text.slice(0, 300)}`);
  else assert.ok(!result.isError, `${name} failed: ${text.slice(0, 500)}`);
  console.error(`✓ ${name}(${JSON.stringify(args)}) -> ${text.split("\n")[0]?.slice(0, 100)}`);
  return { result, text };
}

// Projects
const projects = await call("blikk_search_projects", { query: "Storgatan", response_format: "json" });
const projectPage = projects.result.structuredContent as { items: { id: number; orderNumber: string }[]; total: number };
assert.ok(Array.isArray(projectPage.items), "search_projects JSON should have items");
if (usingMock) assert.equal(projectPage.items[0]?.orderNumber, "1042");
const projectId = projectPage.items[0]?.id;

if (projectId) {
  const project = await call("blikk_get_project", { project_id: projectId });
  if (usingMock) assert.match(project.text, /Reported hours by activity/);
}
if (usingMock) await call("blikk_get_project", { order_number: "1043", include_time_calculation: false });
await call("blikk_get_project", {}, true); // needs an ID or number

// Time
await call("blikk_list_time_reports", { from: "2026-12-01", to: "2026-12-11", page_size: 5 });
const summary = await call("blikk_summarize_hours", { from: "2026-11-01", to: "2026-11-30", group_by: "user", response_format: "json" });
const sums = summary.result.structuredContent as { total: { hours: number; entries: number }; groups: { group: string; hours: number }[]; complete: boolean };
assert.ok(sums.complete, "summary should be complete");
if (usingMock) {
  // Cross-check against the raw list: add up every page of November
  let manual = 0;
  let entries = 0;
  for (let page = 1; ; page++) {
    const listed = await client.callTool({ name: "blikk_list_time_reports", arguments: { from: "2026-11-01", to: "2026-11-30", page, page_size: 20, response_format: "json" } });
    const data = listed.structuredContent as { items: { hours: number }[]; has_more: boolean; omitted_from_this_page?: number };
    assert.ok(!data.omitted_from_this_page, "a 20-item page should fit the size limit");
    for (const item of data.items) manual += item.hours;
    entries += data.items.length;
    if (!data.has_more) break;
  }
  assert.equal(sums.total.hours, Math.round(manual * 100) / 100, "summarize_hours total should equal the listed hours");
  assert.equal(sums.total.entries, entries);
  assert.equal(sums.groups.reduce((s, g) => s + g.hours, 0).toFixed(2), sums.total.hours.toFixed(2));
}
await call("blikk_summarize_hours", { from: "2026-11-01", to: "2026-12-31", group_by: "week" });
await call("blikk_summarize_hours", { from: "2026-11-01", to: "2026-12-31", group_by: "customer", invoice_status: "pending" });
await call("blikk_summarize_hours", { from: "2026-12-31", to: "2026-11-01" }, true); // reversed dates
await call("blikk_get_user_day_statistics", { from: "2026-12-01", to: "2026-12-11" });
await call("blikk_get_user_day_statistics", { from: "2026-10-01", to: "2026-12-11" }, true); // > 31 days

// Sales
const contacts = await call("blikk_search_contacts", { query: "Solgläntan", response_format: "json" });
const contactId = (contacts.result.structuredContent as { items: { id: number }[] }).items[0]?.id;
if (contactId) await call("blikk_get_contact", { contact_id: contactId });
const invoices = await call("blikk_list_invoices", { response_format: "json" });
const invoiceId = (invoices.result.structuredContent as { items: { id: number }[] }).items[0]?.id;
if (invoiceId) await call("blikk_get_invoice", { invoice_id: invoiceId });
await call("blikk_list_offers", {});
await call("blikk_list_opportunities", {});

// Work
await call("blikk_list_tasks", {});
await call("blikk_list_material_reports", { project_id: projectId ?? 1 });
await call("blikk_get_resource_planning", { by: "project", project_id: projectId ?? 1, from: "2026-12-14", to: "2027-01-31" });
await call("blikk_get_resource_planning", { by: "user", from: "2026-12-14", to: "2027-01-31" }, true); // missing user_id

// Admin (the mock answers the first users call with 429 to exercise the retry)
await call("blikk_list_users", { query: "a" });
await call("blikk_search_articles", { query: "rör" });
await call("blikk_list_reference_data", { list: "project_statuses" });
await call("blikk_list_reference_data", { list: "activities" });

// Errors the model must be able to act on
if (usingMock) {
  const denied = await call("blikk_list_supplier_invoices", {}, true);
  assert.match(denied.text, /SupplierInvoice_Read/, "a 403 should name the missing permission");
  const missing = await call("blikk_get_contact", { contact_id: 999999 }, true);
  assert.match(missing.text, /404/);
}
await call("blikk_search_projects", { created_from: "1 december" }, true); // bad date format
await call("blikk_list_time_reports", { page_size: 500 }, true); // page_size > 100

await client.close();
console.error("\nSmoke test passed");
