import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { BlikkClient } from "../blikk.js";
import {
  block,
  field,
  fmtNum,
  isObj,
  pagedResult,
  pageField,
  pageSizeField,
  READ_ONLY,
  refName,
  responseFormatField,
  text,
  type Obj
} from "../format.js";

/** Small lookup lists, so the model can turn names into the IDs other tools filter on. */
const REFERENCE_LISTS = {
  project_statuses: "/v1/Admin/ProjectStatuses",
  project_tags: "/v1/Admin/ProjectTags",
  project_categories: "/v1/Admin/ProjectCategories",
  activities: "/v1/Admin/Activities",
  departments: "/v1/Admin/Departments",
  cost_centers: "/v1/Admin/CostCenters",
  time_codes: "/v1/Admin/TimeCodes",
  opportunity_statuses: "/v1/Admin/OpportunityStatuses",
  opportunity_tags: "/v1/Admin/OpportunityTags",
  contact_tags: "/v1/Admin/ContactTags",
  internal_projects: "/v1/Admin/InternalProjects",
  absence_projects: "/v1/Admin/AbsenceProjects",
  units: "/v1/admin/units",
  vat_codes: "/v1/admin/vatcodes"
} as const;

type ReferenceList = keyof typeof REFERENCE_LISTS;

function renderReference(item: Obj): string {
  const name = refName(item) ?? text(item.code) ?? "(no name)";
  const extras = [
    text(item.code) && text(item.code) !== name ? `code ${text(item.code)}` : undefined,
    item.isCompletedStatus === true ? "completed status" : undefined,
    item.isActive === false ? "inactive" : undefined,
    fmtNum(item.vat) !== undefined ? `${fmtNum(item.vat)}% VAT` : undefined
  ].filter(Boolean);
  return `- ${name} (id ${text(item.id) ?? "?"})${extras.length ? `: ${extras.join(", ")}` : ""}`;
}

function renderUser(user: Obj): string {
  return block(
    `## ${text(user.name) ?? text(user.fullName) ?? "(no name)"} (id ${text(user.id)})`,
    field("Email", text(user.email)),
    field("Phone", text(user.phoneNumber) ?? text(user.cellPhoneNumber)),
    field("Role", text(user.role) ?? text(user.userRole)),
    field("Department", refName(user.department)),
    field("Employee number", text(user.employeeNumber)),
    field("Status", user.isDeleted === true ? "deleted" : user.isRestricted === true ? "restricted" : undefined)
  );
}

function renderArticle(article: Obj): string {
  return block(
    `## ${text(article.articleNumber) ? `${text(article.articleNumber)} ` : ""}${text(article.name) ?? text(article.title) ?? "(no name)"} (id ${text(article.id)})`,
    field("Type", text(article.type) ?? text(article.objectName)),
    field("Unit", refName(article.unit) ?? text(article.unitText)),
    field("Price", fmtNum(article.price ?? article.pricePerUnit ?? article.salesPrice)),
    field("Cost", fmtNum(article.cost ?? article.costPerUnit ?? article.purchasePrice)),
    field("Inactive", isObj(article) && article.isActive === false ? "yes" : undefined)
  );
}

export function registerAdminTools(server: McpServer, client: () => BlikkClient): void {
  server.registerTool(
    "blikk_list_users",
    {
      title: "List Blikk users",
      description: `List the people (users/employees) in Blikk with their IDs. Use this to find user IDs for blikk_list_time_reports, blikk_summarize_hours, blikk_list_tasks and blikk_get_resource_planning.

Example: "Find Anna" -> query="Anna"`,
      inputSchema: z.strictObject({
        query: z.string().min(1).max(200).optional().describe("Free text matched against name and email"),
        include_deleted: z.boolean().default(false).describe("Also include deleted users"),
        include_restricted: z.boolean().default(false).describe("Also include restricted users"),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/Admin/Users",
        { "filter.query": args.query, "filter.includeDeleted": args.include_deleted, "filter.includeRestricted": args.include_restricted, sortBy: "name", sortOrder: "ascending" },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({ title: "Users", data, format: args.response_format, renderItem: renderUser, emptyMessage: "No users match." });
    }
  );

  server.registerTool(
    "blikk_search_articles",
    {
      title: "Search Blikk articles",
      description: `Search the article register (artiklar): materials, time articles, equipment, additions and allowances, with article number, unit and price.

Example: "What do we charge for a site visit?" -> query="besök", type="time"`,
      inputSchema: z.strictObject({
        query: z.string().min(1).max(200).optional().describe("Free text matched against article number and name"),
        type: z
          .enum(["all", "material", "time", "equipment", "addition", "allowance"])
          .default("all")
          .describe("Article type; Blikk itself defaults to 'material'"),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/admin/articles",
        { type: args.type, "filter.query": args.query, sortBy: "name", sortOrder: "ascending" },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({ title: "Articles", data, format: args.response_format, renderItem: renderArticle, emptyMessage: "No articles match." });
    }
  );

  server.registerTool(
    "blikk_list_reference_data",
    {
      title: "List Blikk reference data",
      description: `List one of Blikk's lookup lists with names and IDs: ${Object.keys(REFERENCE_LISTS).join(", ")}.

Use it to turn a name into the ID other tools filter on, e.g. the status ID for "Pågående" before calling blikk_search_projects with status_ids.`,
      inputSchema: z.strictObject({
        list: z.enum(Object.keys(REFERENCE_LISTS) as [ReferenceList, ...ReferenceList[]]).describe("Which list to fetch"),
        page: pageField,
        page_size: z.number().int().min(1).max(100).default(100).describe("Items per page, 1-100 (default 100)"),
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(REFERENCE_LISTS[args.list], {}, args.page, args.page_size, ctx.mcpReq.signal);
      return pagedResult({
        title: args.list.replace(/_/g, " "),
        data,
        format: args.response_format,
        renderItem: renderReference,
        emptyMessage: `The ${args.list.replace(/_/g, " ")} list is empty.`
      });
    }
  );
}
