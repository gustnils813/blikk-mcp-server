/**
 * A small fake Blikk API for testing without real credentials.
 * Shapes follow the examples in https://publicapidocs.blikk.com.
 *
 *   npm run mock            # listens on http://127.0.0.1:8790
 *   BLIKK_API_BASE_URL=http://127.0.0.1:8790 BLIKK_APP_ID=test BLIKK_APP_SECRET=secret ...
 *
 * Behaviour worth testing:
 * - POST /v1/Auth/Token checks Basic test:secret (wrong credentials -> 400, like real Blikk)
 * - the first GET /v1/Admin/Users answers 429 once (rate-limit retry)
 * - /v1/Core/SupplierInvoices answers 403 with permissionsRequired (missing permission)
 * - every request is logged to stderr with its query string
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 8790);
const APP_ID = "test";
const APP_SECRET = "secret";
const TOKEN = "mock-access-token";

const r = (objectName: string, id: number, name: string) => ({ objectName, id, name });

const users = [
  { objectName: "admin.user", id: 1, name: "Anna Lindqvist", email: "anna@exempelbygg.se", role: "administrator", department: r("admin.department", 1, "Kontor") },
  { objectName: "admin.user", id: 2, name: "Erik Johansson", email: "erik@exempelbygg.se", role: "worker", department: r("admin.department", 2, "Snickare") },
  { objectName: "admin.user", id: 3, name: "Sara Nilsson", email: "sara@exempelbygg.se", role: "worker", department: r("admin.department", 2, "Snickare") }
];

const contacts = [
  { objectName: "core.contact", id: 101, guid: "c-101", name: "Brf Solgläntan", contactType: "company", customerNumber: "K1001", organizationalOrSocialSecurityNumber: "769600-1234", email: "styrelsen@solglantan.se", phoneNumber: "021-123456", cellPhoneNumber: null, visitingAddress: { objectName: "core.address", streetAddress: "Storgatan 12", postalCode: "722 15", city: "Västerås", countryName: "Sverige" }, company: null, created: "2025-03-01 09:00:00 +00:00", lastUpdated: null },
  { objectName: "core.contact", id: 102, guid: "c-102", name: "Västerås Fastigheter AB", contactType: "company", customerNumber: "K1002", organizationalOrSocialSecurityNumber: "556700-9876", email: "info@vfast.se", phoneNumber: "021-654321", visitingAddress: { objectName: "core.address", streetAddress: "Kopparbergsvägen 5", postalCode: "722 13", city: "Västerås", countryName: "Sverige" }, company: null, created: "2024-11-10 09:00:00 +00:00", lastUpdated: "2026-12-02 10:00:00 +00:00" },
  { objectName: "core.contact", id: 103, guid: "c-103", name: "Lars Berg", contactType: "person", customerNumber: "K1003", email: "lars.berg@example.se", phoneNumber: null, cellPhoneNumber: "070-1112233", visitingAddress: { objectName: "core.address", streetAddress: "Björkvägen 3", postalCode: "723 40", city: "Västerås", countryName: "Sverige" }, company: null, created: "2026-10-01 09:00:00 +00:00", lastUpdated: null }
];

const statuses = [
  { objectName: "admin.projectStatus", id: 1, name: "Pågående", isCompletedStatus: false },
  { objectName: "admin.projectStatus", id: 2, name: "Avslutad", isCompletedStatus: true }
];

const projects = [
  { objectName: "core.project", id: 501, orderNumber: "1042", title: "Stambyte Storgatan 12", status: statuses[0], category: { objectName: "admin.projectCategory", id: 1, name: "ROT", color: "#00f" }, customer: r("core.contact", 101, "Brf Solgläntan"), projectManager: r("admin.user", 1, "Anna Lindqvist"), startDate: "2026-11-02", endDate: "2027-01-31", invoiceType: "currentAccount", tags: [{ objectName: "admin.projectTag", id: 7, title: "Prioriterad", color: "#f00" }], location: { objectName: "core.location", streetAddress: "Storgatan 12", city: "Västerås" }, costCenter: { objectName: "admin.costCenter", id: 3, name: "Bygg", code: "300" }, created: "2026-10-20 08:00:00 +00:00", updated: null },
  { objectName: "core.project", id: 502, orderNumber: "1043", title: "Köksrenovering Björkvägen", status: statuses[0], category: { objectName: "admin.projectCategory", id: 1, name: "ROT", color: "#00f" }, customer: r("core.contact", 103, "Lars Berg"), projectManager: r("admin.user", 2, "Erik Johansson"), startDate: "2026-11-16", endDate: "2026-12-18", invoiceType: "fixedPrice", tags: [], location: { objectName: "core.location", streetAddress: "Björkvägen 3", city: "Västerås" }, costCenter: null, created: "2026-11-01 08:00:00 +00:00", updated: null },
  { objectName: "core.project", id: 503, orderNumber: "1038", title: "Fönsterbyte Kopparbergsvägen", status: statuses[1], category: { objectName: "admin.projectCategory", id: 2, name: "Service", color: "#0f0" }, customer: r("core.contact", 102, "Västerås Fastigheter AB"), projectManager: r("admin.user", 1, "Anna Lindqvist"), startDate: "2026-09-01", endDate: "2026-10-15", invoiceType: "currentAccount", tags: [], location: null, costCenter: null, created: "2026-08-15 08:00:00 +00:00", updated: "2026-10-20 08:00:00 +00:00" }
];

const activities = [r("admin.activity", 1, "Snickeri"), r("admin.activity", 2, "Rivning"), r("admin.activity", 3, "Projektledning")];

// Deterministic time reports: Nov 2 - Dec 11, 2026, weekdays
const timeReports: Record<string, unknown>[] = [];
{
  let id = 9000;
  const start = Date.UTC(2026, 10, 2);
  for (let dayIndex = 0; dayIndex < 40; dayIndex++) {
    const date = new Date(start + dayIndex * 86_400_000);
    if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
    const iso = date.toISOString().slice(0, 10);
    const plan: Array<[number, number, number, number]> = [
      [2, 501, 1, 8],
      [3, dayIndex % 2 === 0 ? 501 : 502, dayIndex % 3 === 0 ? 2 : 1, 7.5],
      [1, 501, 3, dayIndex % 5 === 0 ? 2 : 0]
    ];
    for (const [userId, projectId, activityId, hours] of plan) {
      if (!hours) continue;
      const project = projects.find((p) => p.id === projectId)!;
      const invoiced = iso < "2026-12-01" && projectId === 501;
      timeReports.push({
        objectName: "core.timeReport",
        id: id++,
        date: iso,
        clockStart: "07:00",
        clockEnd: hours >= 8 ? "16:00" : "15:30",
        hours,
        invoiceableHours: activityId === 3 ? 0 : hours,
        breakMinutes: 60,
        comment: activityId === 2 ? "Rivning badrum" : "",
        user: r("admin.user", userId, users.find((u) => u.id === userId)!.name),
        contact: project.customer,
        activity: activities.find((a) => a.id === activityId),
        project: { objectName: "core.project", id: project.id, name: project.title, number: project.orderNumber },
        internalProject: null,
        absenceProject: null,
        invoiceId: invoiced ? 7001 : null,
        invoicedDate: invoiced ? "2026-12-01 09:00:00 +00:00" : null,
        invoiceDraftId: null,
        sentToAttestDate: iso < "2026-12-07" ? `${iso} 17:00:00 +00:00` : null,
        attestedDate: iso < "2026-11-30" ? `${iso} 18:00:00 +00:00` : null,
        createdDate: `${iso} 16:00:00 +00:00`,
        updatedDate: `${iso} 16:00:00 +00:00`
      });
    }
  }
}

const invoices = [
  { objectName: "core.invoice", id: 7001, invoiceNumber: 2026118, createdDate: "2026-12-01 09:00:00 +00:00", invoiceDate: "2026-12-01 00:00:00 +00:00", fromDate: "2026-11-01", toDate: "2026-11-30", customer: r("core.contact", 101, "Brf Solgläntan"), sum: 184500, sentToEconomySystem: "2026-12-01 10:00:00 +00:00", rows: [{ text: "Snickeri november", quantity: 246, totalAmount: 159900 }, { text: "Rivning", quantity: 36, totalAmount: 24600 }] },
  { objectName: "core.invoice", id: 7002, invoiceNumber: 2026119, createdDate: "2026-10-20 09:00:00 +00:00", invoiceDate: "2026-10-20 00:00:00 +00:00", fromDate: "2026-09-01", toDate: "2026-10-15", customer: r("core.contact", 102, "Västerås Fastigheter AB"), sum: 96200, sentToEconomySystem: null, rows: [] }
];

const offers = [
  { objectName: "core.offer", id: 301, offerNumber: 88, version: 2, title: "Badrumsrenovering Ekgatan", offerValue: 245000, hasPdf: true, user: r("admin.user", 1, "Anna Lindqvist"), customer: r("core.contact", 102, "Västerås Fastigheter AB"), opportunity: r("core.opportunity", 401, "Ekgatan badrum"), offerState: "sent", createdDate: "2026-12-03 09:00:00 +00:00", updatedDate: "2026-12-05 09:00:00 +00:00" }
];

const opportunities = [
  { objectName: "core.opportunity", id: 401, title: "Ekgatan badrum", turnover: 245000, hasOffers: true, user: r("admin.user", 1, "Anna Lindqvist"), customer: r("core.contact", 102, "Västerås Fastigheter AB"), contact: null, opportunityState: "open", status: r("admin.opportunityStatus", 2, "Offert skickad"), estimatedClosingDate: "2027-01-15", closedDate: null, tags: [], createdDate: "2026-11-20 09:00:00 +00:00", updatedDate: "2026-12-05 09:00:00 +00:00" }
];

const tasks = [
  { objectName: "core.task", id: 601, title: "Beställa kakel", description: "Kund har valt kakel, beställ hos Beijer.", completedDate: null, estimate: 1, startDate: "2026-12-14", endDate: "2026-12-15", tags: [], members: [{ objectName: "core.taskMember", userId: 2, userName: "Erik Johansson" }], board: r("core.taskBoard", 1, "Projekt"), boardColumn: r("core.taskBoardColumn", 1, "Att göra"), project: { objectName: "core.project", id: 502, name: "Köksrenovering Björkvägen", number: "1043" } }
];

const materials = [
  { objectName: "core.materialReport", id: 801, articleNumber: "R-110", title: "Avloppsrör 110 mm", unitText: "m", consumedUnits: 24, invoiceableUnits: 24, costPerUnit: 95, pricePerUnit: 140, totalAmount: 3360, toBeInvoiced: true, invoiceId: null, project: { objectName: "core.project", id: 501, name: "Stambyte Storgatan 12", number: "1042" }, createdDate: "2026-11-10 12:00:00 +00:00" }
];

const reference: Record<string, unknown[]> = {
  "/v1/admin/projectstatuses": statuses,
  "/v1/admin/activities": activities,
  "/v1/admin/projecttags": [{ objectName: "admin.projectTag", id: 7, title: "Prioriterad", color: "#f00" }],
  "/v1/admin/projectcategories": [r("admin.projectCategory", 1, "ROT"), r("admin.projectCategory", 2, "Service")],
  "/v1/admin/departments": [r("admin.department", 1, "Kontor"), r("admin.department", 2, "Snickare")],
  "/v1/admin/articles": [{ objectName: "admin.article.material", id: 1, articleNumber: "R-110", name: "Avloppsrör 110 mm", unit: r("admin.unit", 1, "m"), price: 140, cost: 95 }]
};

let usersCalls = 0;
let requestCount = 0;

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function paged(res: ServerResponse, url: URL, items: unknown[]) {
  const page = Number(url.searchParams.get("page"));
  const pageSize = Number(url.searchParams.get("pageSize") ?? 25);
  if (!page) return send(res, 400, { message: "The page parameter is required.", modelState: { page: ["Required"] } });
  const slice = items.slice((page - 1) * pageSize, page * pageSize);
  send(res, 200, {
    objectName: "generic.pagedlist",
    page,
    pageSize,
    itemCount: slice.length,
    totalItemCount: items.length,
    totalPages: Math.max(1, Math.ceil(items.length / pageSize)),
    items: slice
  });
}

const textMatch = (value: unknown, query: string | null) => !query || JSON.stringify(value).toLowerCase().includes(query.toLowerCase());
const ids = (value: string | null) => (value ? value.split(",").map(Number) : undefined);

function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  const path = url.pathname.toLowerCase();
  requestCount++;
  console.error(`[mock] ${req.method} ${url.pathname}${url.search}`);

  if (req.method === "POST" && path === "/v1/auth/token") {
    const expected = `Basic ${Buffer.from(`${APP_ID}:${APP_SECRET}`).toString("base64")}`;
    // Real Blikk answers missing or wrong credentials here with 400, not 401
    if (req.headers.authorization !== expected) return send(res, 400, { message: "Invalid authentication scheme and/or value." });
    const expires = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19) + " +00:00";
    return send(res, 200, { objectName: "auth.token", accessToken: TOKEN, expires });
  }

  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 401, { message: "Unauthorized" });
  if (req.method !== "GET") return send(res, 405, { message: "Read-only mock" });

  const q = url.searchParams;
  if (path === "/v1/admin/users") {
    if (usersCalls++ === 0) return send(res, 429, { waitInSeconds: 1 }, { "Retry-After": "1" });
    return paged(res, url, users.filter((u) => textMatch(u, q.get("filter.query"))));
  }
  if (path === "/v1/core/supplierinvoices") {
    return send(res, 403, { message: "Forbidden", ipAddressAllowed: true, permissionsRequired: ["SupplierInvoice_Read"] });
  }
  if (path === "/v1/core/projects") {
    const statusIds = ids(q.get("filter.projectStatusIds"));
    return paged(res, url, projects.filter((p) => textMatch([p.orderNumber, p.title, p.customer], q.get("filter.query")) && (!statusIds || statusIds.includes(p.status!.id))));
  }
  const projectMatch = path.match(/^\/v1\/core\/projects\/(\d+)(\/timecalculation)?$/);
  if (projectMatch) {
    const project = projects.find((p) => p.id === Number(projectMatch[1]));
    if (!project) return send(res, 404, { message: "Not found" });
    if (projectMatch[2]) {
      const rows = activities.map((activity) => ({
        objectName: "core.activityCalculation",
        activity,
        calculation: timeReports.filter((t: any) => t.project.id === project.id && t.activity.id === activity.id).reduce((sum, t: any) => sum + t.hours, 0)
      }));
      return send(res, 200, { objectName: "core.timeCalculation", total: rows.reduce((s, x) => s + x.calculation, 0), isTotal: false, isByActivity: true, activityCalculations: rows, userActivityCalculations: null });
    }
    return send(res, 200, { ...project, description: "Byte av stammar i 24 lägenheter.", readyForInvoice: false, allIsMember: false, members: users.map((u) => r("admin.user", u.id, u.name)), completedDate: null });
  }
  const orderMatch = path.match(/^\/v1\/core\/projects\/order\/(.+)$/);
  if (orderMatch) {
    const project = projects.find((p) => p.orderNumber === decodeURIComponent(orderMatch[1]!));
    return project ? send(res, 200, project) : send(res, 404, { message: "Not found" });
  }
  if (path === "/v1/core/timereports") {
    const from = q.get("filter.from");
    const to = q.get("filter.to");
    const userIds = ids(q.get("filter.userIds"));
    const projectId = q.get("filter.projectId");
    const contactId = q.get("filter.contactId");
    const invoiceStatus = q.get("filter.invoiceStatus");
    const items = timeReports.filter((t: any) =>
      (!from || t.date >= from) &&
      (!to || t.date <= to) &&
      (!userIds || userIds.includes(t.user.id)) &&
      (!projectId || t.project.id === Number(projectId)) &&
      (!contactId || t.contact.id === Number(contactId)) &&
      (!invoiceStatus || (invoiceStatus === "invoiced" ? t.invoiceId : invoiceStatus === "pending" ? !t.invoiceId && !t.invoiceDraftId : t.invoiceDraftId))
    );
    if (q.get("sortOrder") === "descending") items.sort((a: any, b: any) => b.date.localeCompare(a.date));
    return paged(res, url, items);
  }
  if (path === "/v1/core/timereports/userdaystatistics") {
    return paged(res, url, users.map((u) => ({ objectName: "core.userDayStatistics", user: r("admin.user", u.id, u.name), days: [{ date: q.get("filter.from"), reportedHours: 8, scheduledHours: 8 }] })));
  }
  if (path === "/v1/core/contacts") return paged(res, url, contacts.filter((c) => textMatch(c, q.get("filter.query"))));
  const contactMatch = path.match(/^\/v1\/core\/contacts\/(\d+)$/);
  if (contactMatch) {
    const contact = contacts.find((c) => c.id === Number(contactMatch[1]));
    return contact
      ? send(res, 200, { ...contact, isActive: true, isCustomer: true, isSupplier: false, invoiceEmail: "faktura@example.se", vatNumber: "SE556700987601", tags: [], contactPersons: [{ name: "Maria Ek", email: "maria@example.se", phoneNumber: "070-555 12 34" }] })
      : send(res, 404, { message: "Not found" });
  }
  if (path === "/v1/core/invoices") {
    const customerId = q.get("filter.customerId");
    return paged(res, url, invoices.filter((i) => !customerId || i.customer.id === Number(customerId)).map(({ rows, invoiceNumber, ...rest }) => rest));
  }
  const invoiceMatch = path.match(/^\/v1\/core\/invoices\/(\d+)$/);
  if (invoiceMatch) {
    const invoice = invoices.find((i) => i.id === Number(invoiceMatch[1]));
    return invoice ? send(res, 200, invoice) : send(res, 404, { message: "Not found" });
  }
  if (path === "/v1/core/offers") return paged(res, url, offers);
  if (path === "/v1/core/opportunities") return paged(res, url, opportunities);
  if (path === "/v1/core/tasks") return paged(res, url, tasks.filter((t) => !q.get("filter.projectId") || t.project.id === Number(q.get("filter.projectId"))));
  if (path === "/v1/core/materialreports") return paged(res, url, materials.filter((m) => !q.get("filter.projectId") || m.project.id === Number(q.get("filter.projectId"))));
  if (path.startsWith("/v1/core/planning/getplanningsummaries/")) {
    if (!q.get("fromDate") || !q.get("toDate")) return send(res, 400, { message: "fromDate and toDate are required" });
    return paged(res, url, [{ objectName: "core.planningSummary", project: r("core.project", 501, "Stambyte Storgatan 12"), periods: [{ period: "2026-W51", plannedHours: 32 }] }]);
  }
  if (reference[path]) return paged(res, url, reference[path]!);
  if (path.startsWith("/v1/admin/")) return paged(res, url, []);

  send(res, 404, { message: `Unknown endpoint ${url.pathname}` });
}

createServer(handle).listen(PORT, "127.0.0.1", () => console.error(`[mock] Blikk mock API on http://127.0.0.1:${PORT}`));
export { requestCount };
