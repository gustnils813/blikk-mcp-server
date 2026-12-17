/**
 * Shared input fields and output formatting for the Blikk tools.
 */
import type { CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { PagedList } from "./blikk.js";

export const CHARACTER_LIMIT = 25_000;

export enum ResponseFormat {
  MARKDOWN = "markdown",
  JSON = "json"
}

// ---- Reusable input fields ----

export const responseFormatField = z
  .enum(ResponseFormat)
  .default(ResponseFormat.MARKDOWN)
  .describe("'markdown' (default) for a readable summary, 'json' for every field Blikk returns");

export const pageField = z.number().int().min(1).default(1).describe("Page number, starting at 1");

export const pageSizeField = z
  .number()
  .int()
  .min(1)
  .max(100)
  .default(25)
  .describe("Items per page, 1-100 (default 25)");

export const dateField = (description: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD, e.g. 2026-12-01")
    .describe(`${description} (YYYY-MM-DD)`);

export const idField = (description: string) => z.number().int().positive().describe(description);

export const idListField = (description: string) =>
  z.array(z.number().int().positive()).min(1).max(50).describe(description);

export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true
} as const;

// ---- Value helpers (Blikk objects are loosely typed, so read them defensively) ----

export type Obj = Record<string, unknown>;

export const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

export function text(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

/** "Name" of a Blikk reference object ({ id, name } / { id, title } / { userId, userName }). */
export function refName(value: unknown): string | undefined {
  if (!isObj(value)) return text(value);
  const name = text(value.name) ?? text(value.title) ?? text(value.userName);
  const number = text(value.number);
  if (number && name) return `${number} ${name}`;
  return name ?? number;
}

/** "Name (id 12)" for a Blikk reference object. */
export function ref(value: unknown): string | undefined {
  if (!isObj(value)) return text(value);
  const name = refName(value);
  const id = text(value.id) ?? text(value.userId);
  if (name && id) return `${name} (id ${id})`;
  return name ?? (id ? `id ${id}` : undefined);
}

/** First 10 characters of a Blikk date/datetime ("2026-12-17 08:49:24 +00:00" -> "2026-12-17"). */
export function day(value: unknown): string | undefined {
  const value_ = text(value);
  return value_ ? value_.slice(0, 10) : undefined;
}

export function num(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

export function fmtNum(value: unknown, decimals = 2): string | undefined {
  const n = num(value);
  if (n === undefined) return undefined;
  return Number.isInteger(n) ? String(n) : n.toFixed(decimals).replace(/\.?0+$/, "");
}

export function tagList(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return value.map(refName).filter(Boolean).join(", ") || undefined;
}

/** A markdown bullet, or nothing when the value is missing. */
export function field(label: string, value: string | undefined | false): string | undefined {
  return value ? `- **${label}:** ${value}` : undefined;
}

export function block(heading: string, ...lines: Array<string | undefined>): string {
  return [heading, ...lines.filter((line): line is string => Boolean(line))].join("\n");
}

export function truncateText(value: string | undefined, max = 300): string | undefined {
  if (!value) return undefined;
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

// ---- Results ----

export function textResult(value: string): CallToolResult {
  return { content: [{ type: "text", text: value }] };
}

export function jsonResult(data: Obj): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

/**
 * One page of a Blikk list, as markdown or JSON, kept under CHARACTER_LIMIT by
 * showing fewer items (never by cutting text).
 */
export function pagedResult<T>(options: {
  title: string;
  data: PagedList<T>;
  format: ResponseFormat;
  renderItem: (item: T) => string;
  emptyMessage: string;
}): CallToolResult {
  const { title, data, format, renderItem, emptyMessage } = options;

  if (data.items.length === 0) {
    return format === ResponseFormat.JSON
      ? jsonResult({ total: data.totalItemCount, page: data.page, total_pages: data.totalPages, count: 0, has_more: false, items: [] })
      : textResult(emptyMessage);
  }

  const hasMore = data.page < data.totalPages;
  const render = (items: T[]) => {
    const omitted = data.items.length - items.length;
    if (format === ResponseFormat.JSON) {
      const page: Obj = {
        total: data.totalItemCount,
        page: data.page,
        page_size: data.pageSize,
        total_pages: data.totalPages,
        count: items.length,
        has_more: hasMore,
        ...(hasMore ? { next_page: data.page + 1 } : {}),
        ...(omitted > 0 ? { omitted_from_this_page: omitted, note: "Response size limit reached: call again with a smaller page_size to see every item." } : {}),
        items
      };
      return { page, text: JSON.stringify(page, null, 2) };
    }
    const lines = [
      `# ${title}`,
      `Showing ${items.length} of ${data.totalItemCount} (page ${data.page} of ${data.totalPages}).`,
      "",
      items.map(renderItem).join("\n\n")
    ];
    if (omitted > 0) lines.push("", `${omitted} more item(s) on this page were left out to keep the response short. Call again with a smaller page_size.`);
    if (hasMore) lines.push("", `More results: call again with page=${data.page + 1}.`);
    return { page: undefined, text: lines.join("\n") };
  };

  let items = data.items;
  let result = render(items);
  while (items.length > 1 && result.text.length > CHARACTER_LIMIT) {
    items = items.slice(0, Math.ceil(items.length / 2));
    result = render(items);
  }

  return result.page ? { content: [{ type: "text", text: result.text }], structuredContent: result.page } : textResult(result.text);
}

/** A single Blikk object: markdown summary or the full JSON. */
export function objectResult(data: Obj, format: ResponseFormat, renderMarkdown: (data: Obj) => string): CallToolResult {
  if (format === ResponseFormat.JSON) return jsonResult(data);
  const markdown = renderMarkdown(data);
  return textResult(
    markdown.length > CHARACTER_LIMIT ? `${markdown.slice(0, CHARACTER_LIMIT)}\n\n(Output shortened. Use response_format='json' for the full record.)` : markdown
  );
}

/** Markdown for objects whose shape Blikk doesn't document: a compact JSON block. */
export function rawBlock(value: unknown): string {
  return "```json\n" + JSON.stringify(value, null, 2) + "\n```";
}
