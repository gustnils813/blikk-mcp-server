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
  objectResult,
  pagedResult,
  pageField,
  pageSizeField,
  READ_ONLY,
  ref,
  refName,
  responseFormatField,
  tagList,
  text,
  truncateText,
  type Obj
} from "../format.js";

export function renderProjectSummary(project: Obj): string {
  const status = isObj(project.status)
    ? `${refName(project.status)}${project.status.isCompletedStatus ? " (completed)" : ""}`
    : undefined;
  return block(
    `## ${text(project.orderNumber) ?? "?"} ${text(project.title) ?? "(untitled)"} (id ${text(project.id)})`,
    field("Customer", ref(project.customer)),
    field("Status", status),
    field("Category", refName(project.category)),
    field("Project manager", refName(project.projectManager)),
    field("Dates", [day(project.startDate), day(project.endDate)].filter(Boolean).join(" → ") || undefined),
    field("Tags", tagList(project.tags)),
    field("Invoice type", text(project.invoiceType)),
    field("Location", isObj(project.location) ? [text(project.location.streetAddress), text(project.location.city)].filter(Boolean).join(", ") || undefined : undefined)
  );
}

function renderProjectDetails(project: Obj): string {
  const lines = [
    renderProjectSummary(project),
    field("Description", truncateText(text(project.description), 1000)),
    field("Ready for invoice", project.readyForInvoice === true ? "yes" : project.readyForInvoice === false ? "no" : undefined),
    field("Completed", day(project.completedDate)),
    field("Cost center", refName(project.costCenter)),
    field("Your reference", text(project.yourReference)),
    field("Our reference", text(project.ourReference)),
    field("Important invoice information", text(project.importantInvoiceInformation)),
    field(
      "Members",
      project.allIsMember === true
        ? "everyone"
        : Array.isArray(project.members)
          ? project.members.map(refName).filter(Boolean).join(", ")
          : undefined
    ),
    field("Created", day(project.created))
  ];

  const calc = project.timeCalculation;
  if (isObj(calc)) {
    lines.push("", "### Reported hours by activity");
    lines.push(field("Total", fmtNum(calc.total)) ?? "- Total: unknown");
    if (Array.isArray(calc.activityCalculations)) {
      for (const row of calc.activityCalculations) {
        if (isObj(row)) lines.push(`- ${refName(row.activity) ?? "Unknown activity"}: ${fmtNum(row.calculation) ?? "?"}`);
      }
    }
  }
  return lines.filter((line) => line !== undefined).join("\n");
}

export function registerProjectTools(server: McpServer, client: () => BlikkClient): void {
  server.registerTool(
    "blikk_search_projects",
    {
      title: "Search Blikk projects",
      description: `Search and list projects (orders/jobs) in Blikk.

Returns project number, title, customer, status, manager, dates and tags. All filters are optional; with none, lists all projects.
Use blikk_get_project for full details of one project, and blikk_list_reference_data to look up status, tag or category IDs.

Examples:
  - "Find the Storgatan renovation" -> query="Storgatan"
  - "Projects created in November" -> created_from="2026-11-01", created_to="2026-11-30"`,
      inputSchema: z.strictObject({
        query: z.string().min(1).max(200).optional().describe("Free text matched against project number, title and customer"),
        status_ids: idListField("Only projects with these status IDs").optional(),
        tag_ids: idListField("Only projects with these tag IDs").optional(),
        category_ids: idListField("Only projects in these category IDs").optional(),
        created_from: dateField("Created on or after").optional(),
        created_to: dateField("Created on or before").optional(),
        updated_from: dateField("Updated on or after").optional(),
        updated_to: dateField("Updated on or before").optional(),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/Core/Projects",
        {
          "filter.query": args.query,
          "filter.projectStatusIds": args.status_ids,
          "filter.projectTagIds": args.tag_ids,
          "filter.projectCategoryIds": args.category_ids,
          "filter.createdDateFrom": args.created_from,
          "filter.createdDateTo": args.created_to,
          "filter.updatedDateFrom": args.updated_from,
          "filter.updatedDateTo": args.updated_to
        },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({
        title: args.query ? `Projects matching '${args.query}'` : "Projects",
        data,
        format: args.response_format,
        renderItem: renderProjectSummary,
        emptyMessage: "No projects match. Try a shorter query or fewer filters."
      });
    }
  );

  server.registerTool(
    "blikk_get_project",
    {
      title: "Get a Blikk project",
      description: `Get full details of one project: customer, status, description, references, members, invoice info and, by default, reported hours per activity.

Give either project_id (from blikk_search_projects) or the project/order number shown in Blikk (order_number).
For individual time entries use blikk_list_time_reports with project_id; for totals by person or period use blikk_summarize_hours.`,
      inputSchema: z.strictObject({
        project_id: idField("Blikk's internal project ID").optional(),
        order_number: z.string().min(1).max(50).optional().describe("The project/order number shown in Blikk, e.g. '1042'"),
        include_time_calculation: z.boolean().default(true).describe("Also fetch reported hours per activity (one extra API call)"),
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      if (!args.project_id && !args.order_number) {
        throw new Error("Give either project_id or order_number. Use blikk_search_projects to find them.");
      }
      const api = client();
      const project = args.project_id
        ? await api.get<Obj>(`/v1/Core/Projects/${args.project_id}`, {}, ctx.mcpReq.signal)
        : await api.get<Obj>(`/v1/Core/Projects/order/${encodeURIComponent(args.order_number!)}`, {}, ctx.mcpReq.signal);

      if (args.include_time_calculation && project.id !== undefined) {
        try {
          project.timeCalculation = await api.get<Obj>(`/v1/Core/Projects/${project.id}/TimeCalculation`, {}, ctx.mcpReq.signal);
        } catch (error) {
          project.timeCalculation = { unavailable: error instanceof Error ? error.message : String(error) };
        }
      }
      return objectResult(project, args.response_format, renderProjectDetails);
    }
  );
}
