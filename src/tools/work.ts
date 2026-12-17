import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { BlikkClient } from "../blikk.js";
import {
  block,
  dateField,
  day,
  field,
  fmtNum,
  idField,
  idListField,
  isObj,
  pagedResult,
  pageField,
  pageSizeField,
  rawBlock,
  READ_ONLY,
  ref,
  refName,
  responseFormatField,
  tagList,
  text,
  truncateText,
  type Obj
} from "../format.js";

function renderTask(task: Obj): string {
  const members = Array.isArray(task.members) ? task.members.map(refName).filter(Boolean).join(", ") : undefined;
  return block(
    `## ${text(task.title) ?? "(untitled)"} (id ${text(task.id)})${task.completedDate ? " ✓ done" : ""}`,
    field("Project", ref(task.project)),
    field("Board", [refName(task.board), refName(task.boardColumn)].filter(Boolean).join(" / ") || undefined),
    field("Members", members || undefined),
    field("Dates", [day(task.startDate), day(task.endDate)].filter(Boolean).join(" → ") || undefined),
    field("Estimate", fmtNum(task.estimate) ? `${fmtNum(task.estimate)} h` : undefined),
    field("Completed", day(task.completedDate)),
    field("Tags", tagList(task.tags)),
    field("Description", truncateText(text(task.description)))
  );
}

function renderMaterialReport(report: Obj): string {
  return block(
    `## ${text(report.articleNumber) ? `${text(report.articleNumber)} ` : ""}${text(report.title) ?? refName(report.article) ?? "Material"} (id ${text(report.id)})`,
    field("Project", ref(report.project)),
    field("Quantity", [fmtNum(report.consumedUnits), text(report.unitText)].filter(Boolean).join(" ") || undefined),
    field("Invoiceable quantity", fmtNum(report.invoiceableUnits)),
    field("Price per unit", fmtNum(report.pricePerUnit) ? `${fmtNum(report.pricePerUnit)} kr` : undefined),
    field("Cost per unit", fmtNum(report.costPerUnit) ? `${fmtNum(report.costPerUnit)} kr` : undefined),
    field("Total", fmtNum(report.totalAmount) ? `${fmtNum(report.totalAmount)} kr` : undefined),
    field("Invoiced", report.invoiceId ? `yes (invoice id ${text(report.invoiceId)})` : report.toBeInvoiced === false ? "not to be invoiced" : "not yet"),
    field("Reported", day(report.createdDate))
  );
}

export function registerWorkTools(server: McpServer, client: () => BlikkClient): void {
  server.registerTool(
    "blikk_list_tasks",
    {
      title: "List Blikk tasks",
      description: `List tasks (from task boards) with project, board/column, members, dates, estimate and completion.

Examples:
  - "Open tasks on project 1042" -> project_id=<id>
  - "What is Erik assigned to this week?" -> member_ids=[<Erik's id>], from="2026-12-14", to="2026-12-20"`,
      inputSchema: z.strictObject({
        project_id: idField("Only tasks on this project").optional(),
        task_board_id: idField("Only tasks on this task board").optional(),
        member_ids: idListField("Only tasks assigned to these users").optional(),
        from: dateField("Tasks scheduled from this date").optional(),
        to: dateField("Tasks scheduled up to this date").optional(),
        updated_since: dateField("Created or updated on or after").optional(),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/Core/Tasks",
        {
          "filter.projectId": args.project_id,
          "filter.taskBoardId": args.task_board_id,
          "filter.memberIds": args.member_ids,
          "filter.from": args.from,
          "filter.to": args.to,
          "filter.createdOrUpdatedSince": args.updated_since
        },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({ title: "Tasks", data, format: args.response_format, renderItem: renderTask, emptyMessage: "No tasks match these filters." });
    }
  );

  server.registerTool(
    "blikk_list_material_reports",
    {
      title: "List Blikk material reports",
      description: `List materials reported on projects (materialrapporter): article, quantity, unit price, total and whether invoiced.

Example: "What material has been used on project 1042?" -> project_id=<id>`,
      inputSchema: z.strictObject({
        project_id: idField("Only material on this project").optional(),
        time_report_id: idField("Only material attached to this time report").optional(),
        only_invoiced: z.boolean().optional().describe("true = only material that has been invoiced"),
        query: z.string().min(1).max(200).optional().describe("Free text matched against article number and title"),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/Core/MaterialReports",
        { "filter.projectId": args.project_id, "filter.timeReportId": args.time_report_id, "filter.onlyInvoiced": args.only_invoiced, "filter.query": args.query },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({ title: "Material reports", data, format: args.response_format, renderItem: renderMaterialReport, emptyMessage: "No material reports match these filters." });
    }
  );

  server.registerTool(
    "blikk_get_resource_planning",
    {
      title: "Get Blikk resource planning",
      description: `Get planned (scheduled) time from Blikk's resource planning, summarized per day, week or month. Covers at most 366 days.

- by="user" with user_id: what projects one person is planned on.
- by="project" with project_id: which people are planned on one project.
Planned time is a schedule, not reported hours; compare with blikk_summarize_hours for actuals.`,
      inputSchema: z.strictObject({
        by: z.enum(["user", "project"]).describe("'user' = planning for one person, 'project' = planning for one project"),
        user_id: idField("Required when by='user'").optional(),
        project_id: idField("Required when by='project'").optional(),
        from: dateField("First day"),
        to: dateField("Last day, at most 366 days after 'from'"),
        group_by: z.enum(["day", "week", "month"]).default("week").describe("Granularity of the summaries"),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      if (args.by === "user" && !args.user_id) throw new Error("by='user' needs user_id. Find it with blikk_list_users.");
      if (args.by === "project" && !args.project_id) throw new Error("by='project' needs project_id. Find it with blikk_search_projects.");
      const span = (Date.parse(args.to) - Date.parse(args.from)) / 86_400_000;
      if (span < 0 || span > 366) throw new Error("The period must be 0-366 days, with 'from' on or before 'to'.");

      const path = args.by === "user" ? "/v1/Core/Planning/GetPlanningSummaries/Projects" : "/v1/Core/Planning/GetPlanningSummaries/Users";
      const data = await client().getPage<Obj>(
        path,
        { fromDate: args.from, toDate: args.to, groupBy: args.group_by, userId: args.by === "user" ? args.user_id : undefined, projectId: args.by === "project" ? args.project_id : undefined },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({
        title: `Resource planning ${args.from} to ${args.to}`,
        data,
        format: args.response_format,
        renderItem: (item) => `## ${refName(item.project) ?? refName(item.user) ?? text(item.name) ?? "Planning"}\n${rawBlock(item)}`,
        emptyMessage: "Nothing is planned in this period."
      });
    }
  );

  server.registerTool(
    "blikk_list_supplier_invoices",
    {
      title: "List Blikk supplier invoices",
      description: "List supplier invoices (leverantörsfakturor) registered in Blikk, newest Blikk order first. Returns Blikk's fields per invoice.",
      inputSchema: z.strictObject({
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>("/v1/Core/SupplierInvoices", {}, args.page, args.page_size, ctx.mcpReq.signal);
      return pagedResult({
        title: "Supplier invoices",
        data,
        format: args.response_format,
        renderItem: (item) =>
          block(
            `## ${text(item.invoiceNumber) ?? text(item.supplierInvoiceNumber) ?? "Supplier invoice"} (id ${text(item.id)})`,
            field("Supplier", ref(item.supplier) ?? text(item.supplierName)),
            field("Project", ref(item.project)),
            field("Amount", fmtNum(item.totalAmount ?? item.amount ?? item.sum)),
            field("Invoice date", day(item.invoiceDate)),
            field("Due date", day(item.dueDate)),
            isObj(item) && !ref(item.supplier) && !text(item.supplierName) ? rawBlock(item) : undefined
          ),
        emptyMessage: "No supplier invoices found."
      });
    }
  );
}
