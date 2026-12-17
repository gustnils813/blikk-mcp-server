import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { BlikkClient, Query } from "../blikk.js";
import {
  block,
  dateField,
  day,
  field,
  fmtNum,
  idField,
  idListField,
  isObj,
  jsonResult,
  num,
  pagedResult,
  pageField,
  pageSizeField,
  rawBlock,
  READ_ONLY,
  ref,
  refName,
  ResponseFormat,
  responseFormatField,
  text,
  textResult,
  truncateText,
  type Obj
} from "../format.js";

const SUMMARY_MAX_REPORTS = 3000; // 30 pages of 100; keeps one call under Workers' subrequest limits

const invoiceStatusField = z
  .enum(["pending", "draft", "invoiced"])
  .optional()
  .describe("'pending' = not yet on an invoice, 'draft' = on an invoice draft, 'invoiced' = invoiced");

const timeFilterFields = {
  from: dateField("First day to include").optional(),
  to: dateField("Last day to include").optional(),
  user_ids: idListField("Only these users (IDs from blikk_list_users)").optional(),
  project_id: idField("Only this project (ID from blikk_search_projects)").optional(),
  contact_id: idField("Only this customer/contact (ID from blikk_search_contacts)").optional(),
  activity_id: idField("Only this activity (IDs from blikk_list_reference_data list='activities')").optional(),
  invoice_status: invoiceStatusField
};

type TimeFilterArgs = {
  from?: string;
  to?: string;
  user_ids?: number[];
  project_id?: number;
  contact_id?: number;
  activity_id?: number;
  invoice_status?: "pending" | "draft" | "invoiced";
};

function timeFilterQuery(args: TimeFilterArgs): Query {
  return {
    "filter.from": args.from,
    "filter.to": args.to,
    "filter.userIds": args.user_ids,
    "filter.projectId": args.project_id,
    "filter.contactId": args.contact_id,
    "filter.activityId": args.activity_id,
    "filter.invoiceStatus": args.invoice_status
  };
}

function invoiceState(report: Obj): string {
  if (report.invoiceId !== null && report.invoiceId !== undefined) return "invoiced";
  if (report.invoiceDraftId !== null && report.invoiceDraftId !== undefined) return "on invoice draft";
  return "not invoiced";
}

function attestState(report: Obj): string | undefined {
  if (report.attestedDate) return `attested ${day(report.attestedDate)}`;
  if (report.sentToAttestDate) return `sent to attest ${day(report.sentToAttestDate)}`;
  return undefined;
}

function renderTimeReport(report: Obj): string {
  const project = refName(report.project) ?? refName(report.internalProject) ?? refName(report.absenceProject);
  return block(
    `## ${day(report.date) ?? "?"}: ${fmtNum(report.hours) ?? "?"} h, ${refName(report.user) ?? "unknown user"} (id ${text(report.id)})`,
    field("Project", project ? `${project}${isObj(report.project) && report.project.id ? ` (id ${text(report.project.id)})` : ""}` : undefined),
    field("Customer", ref(report.contact)),
    field("Activity", refName(report.activity)),
    field("Time", report.clockStart && report.clockEnd ? `${text(report.clockStart)}–${text(report.clockEnd)}` : undefined),
    field("Invoiceable hours", fmtNum(report.invoiceableHours)),
    field("Status", [invoiceState(report), attestState(report)].filter(Boolean).join(", ")),
    field("Comment", truncateText(text(report.comment)))
  );
}

type GroupBy = "project" | "user" | "customer" | "activity" | "date" | "week" | "month";

function isoWeek(dateString: string): string {
  const date = new Date(`${dateString}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "unknown";
  const weekday = date.getUTCDay() || 7; // Monday = 1 ... Sunday = 7
  date.setUTCDate(date.getUTCDate() + 4 - weekday); // Thursday decides the ISO year
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function groupKey(report: Obj, groupBy: GroupBy): string {
  const date = day(report.date) ?? "unknown";
  switch (groupBy) {
    case "project":
      return ref(report.project) ?? (refName(report.internalProject) ? `Internal: ${refName(report.internalProject)}` : undefined) ?? (refName(report.absenceProject) ? `Absence: ${refName(report.absenceProject)}` : undefined) ?? "No project";
    case "user":
      return ref(report.user) ?? "Unknown user";
    case "customer":
      return ref(report.contact) ?? "No customer";
    case "activity":
      return refName(report.activity) ?? "No activity";
    case "date":
      return date;
    case "week":
      return isoWeek(date);
    case "month":
      return date.slice(0, 7);
  }
}

export function registerTimeTools(server: McpServer, client: () => BlikkClient): void {
  server.registerTool(
    "blikk_list_time_reports",
    {
      title: "List Blikk time reports",
      description: `List individual time entries (tidrapporter) with date, person, hours, project, customer, activity, comment and invoice/attest status.

All filters are optional and combine. For totals (hours per project, person, customer, week...) use blikk_summarize_hours instead: it adds everything up across all pages.

Examples:
  - "What did Anna report last week?" -> user_ids=[<Anna's id>], from="2026-12-07", to="2026-12-13"
  - "Unbilled time on project 1042" -> project_id=<id>, invoice_status="pending"`,
      inputSchema: z.strictObject({
        ...timeFilterFields,
        task_id: idField("Only time reported on this task").optional(),
        is_sent_to_attest: z.boolean().optional().describe("true = only reports sent for attest, false = only not sent"),
        is_attested: z.boolean().optional().describe("true = only attested (approved) reports, false = only not attested"),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/Core/TimeReports",
        {
          ...timeFilterQuery(args),
          "filter.taskId": args.task_id,
          "filter.isSentToAttest": args.is_sent_to_attest,
          "filter.isAttested": args.is_attested,
          sortBy: "date",
          sortOrder: "descending"
        },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      const period = args.from || args.to ? ` (${args.from ?? "…"} to ${args.to ?? "…"})` : "";
      return pagedResult({
        title: `Time reports${period}`,
        data,
        format: args.response_format,
        renderItem: renderTimeReport,
        emptyMessage: "No time reports match these filters. Check the date range and IDs."
      });
    }
  );

  server.registerTool(
    "blikk_summarize_hours",
    {
      title: "Summarize hours in Blikk",
      description: `Add up reported hours for a period, grouped by project, user, customer, activity, date, ISO week or month.

Reads every matching time report (up to ${SUMMARY_MAX_REPORTS}) and returns, per group: total hours, invoiceable hours, hours not yet invoiced, and the number of entries, plus a grand total.
Use this for questions like "how many hours per project in November", "who worked on project X", "unbilled hours per customer". Use blikk_list_time_reports to see the individual entries.

Examples:
  - "Hours per person last month" -> from="2026-11-01", to="2026-11-30", group_by="user"
  - "Unbilled hours per customer this year" -> from="2026-01-01", to="2026-12-31", group_by="customer", invoice_status="pending"`,
      inputSchema: z.strictObject({
        ...timeFilterFields,
        from: dateField("First day to include"),
        to: dateField("Last day to include"),
        group_by: z
          .enum(["project", "user", "customer", "activity", "date", "week", "month"])
          .default("project")
          .describe("How to group the totals"),
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      if (args.from > args.to) throw new Error("'from' must be on or before 'to'.");
      const { items, totalItemCount, truncated } = await client().getAll<Obj>(
        "/v1/Core/TimeReports",
        timeFilterQuery(args),
        SUMMARY_MAX_REPORTS,
        ctx.mcpReq.signal
      );

      const groups = new Map<string, { hours: number; invoiceable_hours: number; not_invoiced_hours: number; entries: number }>();
      const total = { hours: 0, invoiceable_hours: 0, not_invoiced_hours: 0, entries: 0 };
      for (const report of items) {
        const key = groupKey(report, args.group_by);
        const group = groups.get(key) ?? { hours: 0, invoiceable_hours: 0, not_invoiced_hours: 0, entries: 0 };
        const hours = num(report.hours) ?? 0;
        const invoiceable = num(report.invoiceableHours) ?? 0;
        const notInvoiced = invoiceState(report) === "invoiced" ? 0 : invoiceable;
        for (const target of [group, total]) {
          target.hours += hours;
          target.invoiceable_hours += invoiceable;
          target.not_invoiced_hours += notInvoiced;
          target.entries += 1;
        }
        groups.set(key, group);
      }

      const round = (n: number) => Math.round(n * 100) / 100;
      const sortChronologically = ["date", "week", "month"].includes(args.group_by);
      const rows = [...groups.entries()]
        .map(([group, sums]) => ({
          group,
          hours: round(sums.hours),
          invoiceable_hours: round(sums.invoiceable_hours),
          not_invoiced_hours: round(sums.not_invoiced_hours),
          entries: sums.entries
        }))
        .sort((a, b) => (sortChronologically ? a.group.localeCompare(b.group) : b.hours - a.hours));

      const summary = {
        period: { from: args.from, to: args.to },
        group_by: args.group_by,
        total: { hours: round(total.hours), invoiceable_hours: round(total.invoiceable_hours), not_invoiced_hours: round(total.not_invoiced_hours), entries: total.entries },
        groups: rows,
        complete: !truncated,
        ...(truncated
          ? { note: `Only the first ${items.length} of ${totalItemCount} time reports were included. Narrow the date range or add filters for exact totals.` }
          : {})
      };

      if (args.response_format === ResponseFormat.JSON) return jsonResult(summary);
      if (items.length === 0) return textResult(`No time reports between ${args.from} and ${args.to} match these filters.`);

      const lines = [
        `# Hours ${args.from} to ${args.to}, by ${args.group_by}`,
        "",
        `**Total:** ${fmtNum(summary.total.hours)} h (${fmtNum(summary.total.invoiceable_hours)} invoiceable, ${fmtNum(summary.total.not_invoiced_hours)} invoiceable but not yet invoiced) in ${summary.total.entries} entries`,
        "",
        `| ${args.group_by} | Hours | Invoiceable | Not invoiced | Entries |`,
        "|---|---:|---:|---:|---:|",
        ...rows.map((row) => `| ${row.group.replace(/\|/g, "/")} | ${fmtNum(row.hours)} | ${fmtNum(row.invoiceable_hours)} | ${fmtNum(row.not_invoiced_hours)} | ${row.entries} |`)
      ];
      if (truncated) lines.push("", `⚠️ ${summary.note}`);
      return textResult(lines.join("\n"));
    }
  );

  server.registerTool(
    "blikk_get_user_day_statistics",
    {
      title: "Blikk hours per person per day",
      description: `Get each person's reported time per day for up to 31 days (Blikk's own day statistics), useful for checking who has reported full days or missing time.

For totals across longer periods use blikk_summarize_hours with group_by="user" or "date".`,
      inputSchema: z.strictObject({
        from: dateField("First day"),
        to: dateField("Last day; at most 31 days after 'from'"),
        user_ids: idListField("Only these users").optional(),
        department_ids: idListField("Only users in these departments").optional(),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const span = (Date.parse(args.to) - Date.parse(args.from)) / 86_400_000;
      if (span < 0 || span > 31) throw new Error("The period must be 0-31 days ('from' on or before 'to'). Split longer periods into several calls.");
      const data = await client().getPage<Obj>(
        "/v1/Core/TimeReports/UserDayStatistics",
        { "filter.from": args.from, "filter.to": args.to, "filter.userIds": args.user_ids, "filter.departmentIds": args.department_ids, sortBy: "name", sortOrder: "ascending" },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({
        title: `Day statistics ${args.from} to ${args.to}`,
        data,
        format: args.response_format,
        renderItem: (item) => `## ${refName(item.user) ?? text(item.name) ?? text(item.userName) ?? "User"}\n${rawBlock(item)}`,
        emptyMessage: "No statistics for this period and these filters."
      });
    }
  );
}
