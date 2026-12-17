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

function address(value: unknown): string | undefined {
  if (!isObj(value)) return undefined;
  return [text(value.streetAddress), [text(value.postalCode), text(value.city)].filter(Boolean).join(" ")].filter(Boolean).join(", ") || undefined;
}

function renderContact(contact: Obj): string {
  return block(
    `## ${text(contact.name) ?? "(no name)"} (id ${text(contact.id)})`,
    field("Type", text(contact.contactType)),
    field("Customer number", text(contact.customerNumber)),
    field("Org/personal number", text(contact.organizationalOrSocialSecurityNumber)),
    field("Company", ref(contact.company)),
    field("Email", text(contact.email)),
    field("Phone", [text(contact.phoneNumber), text(contact.cellPhoneNumber)].filter(Boolean).join(", ") || undefined),
    field("Address", address(contact.visitingAddress))
  );
}

function renderContactDetails(contact: Obj): string {
  const people = Array.isArray(contact.contactPersons)
    ? contact.contactPersons
        .filter(isObj)
        .map((person) => [text(person.name), text(person.email), text(person.phoneNumber) ?? text(person.cellPhoneNumber)].filter(Boolean).join(", "))
        .filter(Boolean)
    : [];
  return [
    renderContact(contact),
    field("Active", contact.isActive === false ? "no" : contact.isActive === true ? "yes" : undefined),
    field("Roles", [contact.isCustomer ? "customer" : "", contact.isSupplier ? "supplier" : ""].filter(Boolean).join(", ") || undefined),
    field("Invoice email", text(contact.invoiceEmail)),
    field("Invoice address", address(contact.invoiceAddress)),
    field("Delivery address", address(contact.deliveryAddress)),
    field("VAT number", text(contact.vatNumber)),
    field("Tags", tagList(contact.tags)),
    people.length ? `\n### Contact persons\n${people.map((p) => `- ${p}`).join("\n")}` : undefined
  ]
    .filter(Boolean)
    .join("\n");
}

function renderInvoice(invoice: Obj): string {
  return block(
    `## Invoice ${text(invoice.invoiceNumber) ? `#${text(invoice.invoiceNumber)} ` : ""}(id ${text(invoice.id)}): ${fmtNum(invoice.sum) ?? "?"} kr`,
    field("Customer", ref(invoice.customer)),
    field("Invoice date", day(invoice.invoiceDate)),
    field("Period", [day(invoice.fromDate), day(invoice.toDate)].filter(Boolean).join(" → ") || undefined),
    field("Sent to accounting", day(invoice.sentToEconomySystem) ?? "not yet")
  );
}

function renderInvoiceDetails(invoice: Obj): string {
  const lines = [
    renderInvoice(invoice),
    field("Recipient", [text(invoice.recipientName), text(invoice.recipientCity)].filter(Boolean).join(", ") || undefined),
    field("Invoice text", truncateText(text(invoice.invoiceText), 500)),
    field("Archived", invoice.archived === true ? "yes" : undefined)
  ];
  if (Array.isArray(invoice.rows) && invoice.rows.length) {
    lines.push("", "### Rows");
    for (const row of invoice.rows.filter(isObj).slice(0, 200)) {
      const description = text(row.text) ?? text(row.title) ?? text(row.description) ?? refName(row.article) ?? "Row";
      const amount = fmtNum(row.totalAmount ?? row.sum ?? row.amount);
      const quantity = fmtNum(row.quantity ?? row.units ?? row.invoiceableUnits ?? row.hours);
      lines.push(`- ${description}${quantity ? `, qty ${quantity}` : ""}${amount ? `, ${amount} kr` : ""}`);
    }
  }
  return lines.filter(Boolean).join("\n");
}

function renderOffer(offer: Obj): string {
  return block(
    `## Offer ${text(offer.offerNumber) ?? "?"}${text(offer.version) ? ` v${text(offer.version)}` : ""}: ${text(offer.title) ?? "(untitled)"} (id ${text(offer.id)})`,
    field("Value", fmtNum(offer.offerValue) ? `${fmtNum(offer.offerValue)} kr` : undefined),
    field("State", text(offer.offerState)),
    field("Customer", ref(offer.customer)),
    field("Opportunity", ref(offer.opportunity)),
    field("Owner", refName(offer.user)),
    field("Created", day(offer.createdDate)),
    field("Updated", day(offer.updatedDate))
  );
}

function renderOpportunity(opportunity: Obj): string {
  return block(
    `## ${text(opportunity.title) ?? "(untitled)"} (id ${text(opportunity.id)})`,
    field("Expected turnover", fmtNum(opportunity.turnover) ? `${fmtNum(opportunity.turnover)} kr` : undefined),
    field("State", text(opportunity.opportunityState)),
    field("Status", refName(opportunity.status)),
    field("Customer", ref(opportunity.customer)),
    field("Contact", ref(opportunity.contact)),
    field("Owner", refName(opportunity.user)),
    field("Estimated close", day(opportunity.estimatedClosingDate)),
    field("Closed", day(opportunity.closedDate)),
    field("Has offers", opportunity.hasOffers === true ? "yes" : undefined),
    field("Tags", tagList(opportunity.tags))
  );
}

const createdUpdatedFields = {
  created_from: dateField("Created on or after").optional(),
  created_to: dateField("Created on or before").optional(),
  updated_from: dateField("Updated on or after").optional(),
  updated_to: dateField("Updated on or before").optional()
};

const createdUpdatedQuery = (args: { created_from?: string; created_to?: string; updated_from?: string; updated_to?: string }) => ({
  "filter.createdDateFrom": args.created_from,
  "filter.createdDateTo": args.created_to,
  "filter.updatedDateFrom": args.updated_from,
  "filter.updatedDateTo": args.updated_to
});

export function registerSalesTools(server: McpServer, client: () => BlikkClient): void {
  server.registerTool(
    "blikk_search_contacts",
    {
      title: "Search Blikk contacts",
      description: `Search customers, suppliers and other contacts (companies and people) in Blikk.

Returns name, type, customer number, org number, email, phone and address. Use blikk_get_contact for invoice details, tags and contact persons.

Examples:
  - "Find Byggfirman AB" -> query="Byggfirman"
  - "Contacts changed since December" -> updated_since="2026-12-01"`,
      inputSchema: z.strictObject({
        query: z.string().min(1).max(200).optional().describe("Free text matched against name, customer number, email etc."),
        contact_type: z.string().max(50).optional().describe("Blikk contact type, e.g. 'company' or 'person'"),
        tag_ids: idListField("Only contacts with these tag IDs").optional(),
        updated_since: dateField("Created or updated on or after").optional(),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/Core/Contacts",
        { "filter.query": args.query, "filter.contactType": args.contact_type, "filter.tagIds": args.tag_ids, "filter.createdOrUpdatedSince": args.updated_since },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({
        title: args.query ? `Contacts matching '${args.query}'` : "Contacts",
        data,
        format: args.response_format,
        renderItem: renderContact,
        emptyMessage: "No contacts match. Try part of the name or the customer number."
      });
    }
  );

  server.registerTool(
    "blikk_get_contact",
    {
      title: "Get a Blikk contact",
      description: "Get one contact (customer/supplier) with invoice email and addresses, VAT number, tags and contact persons. Find the ID with blikk_search_contacts.",
      inputSchema: z.strictObject({
        contact_id: idField("Contact ID from blikk_search_contacts"),
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const contact = await client().get<Obj>(`/v1/Core/Contacts/${args.contact_id}`, {}, ctx.mcpReq.signal);
      return objectResult(contact, args.response_format, renderContactDetails);
    }
  );

  server.registerTool(
    "blikk_list_invoices",
    {
      title: "List Blikk invoices",
      description: `List customer invoices created in Blikk with customer, amount, invoice date, period and whether they were sent to the accounting system.

Use blikk_get_invoice for the invoice rows. For hours not yet invoiced, use blikk_summarize_hours with invoice_status="pending".`,
      inputSchema: z.strictObject({
        customer_id: idField("Only invoices to this customer (ID from blikk_search_contacts)").optional(),
        created_since: dateField("Created on or after").optional(),
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/core/invoices",
        { "filter.customerId": args.customer_id, "filter.createdSince": args.created_since },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({ title: "Invoices", data, format: args.response_format, renderItem: renderInvoice, emptyMessage: "No invoices match these filters." });
    }
  );

  server.registerTool(
    "blikk_get_invoice",
    {
      title: "Get a Blikk invoice",
      description: "Get one invoice with its rows (what was invoiced, quantities and amounts). Find the ID with blikk_list_invoices.",
      inputSchema: z.strictObject({
        invoice_id: idField("Invoice ID from blikk_list_invoices"),
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const invoice = await client().get<Obj>(`/v1/core/invoices/${args.invoice_id}`, {}, ctx.mcpReq.signal);
      return objectResult(invoice, args.response_format, renderInvoiceDetails);
    }
  );

  server.registerTool(
    "blikk_list_offers",
    {
      title: "List Blikk offers",
      description: `List offers/quotes (offerter) with number, title, value, state, customer and owner.

Examples:
  - "Offers sent this month" -> created_from="2026-12-01"
  - "Offers for opportunity 55" -> opportunity_id=55`,
      inputSchema: z.strictObject({
        offer_number: z.number().int().positive().optional().describe("A specific offer number"),
        offer_state: z.string().max(50).optional().describe("Blikk offer state, e.g. 'draft', 'sent', 'accepted', 'declined'"),
        opportunity_id: idField("Only offers for this opportunity").optional(),
        ...createdUpdatedFields,
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/Core/Offers",
        { "filter.offerNumber": args.offer_number, "filter.offerState": args.offer_state, "filter.opportunityId": args.opportunity_id, ...createdUpdatedQuery(args) },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({ title: "Offers", data, format: args.response_format, renderItem: renderOffer, emptyMessage: "No offers match these filters." });
    }
  );

  server.registerTool(
    "blikk_list_opportunities",
    {
      title: "List Blikk sales opportunities",
      description: `List sales opportunities (affärsmöjligheter) with expected turnover, state, status, customer, owner and expected closing date. Useful for pipeline questions.

Status and tag IDs come from blikk_list_reference_data (list='opportunity_statuses' / 'opportunity_tags').`,
      inputSchema: z.strictObject({
        opportunity_state: z.string().max(50).optional().describe("Blikk opportunity state, e.g. 'open', 'won', 'lost'"),
        status_ids: idListField("Only these opportunity status IDs").optional(),
        tag_ids: idListField("Only these opportunity tag IDs").optional(),
        ...createdUpdatedFields,
        page: pageField,
        page_size: pageSizeField,
        response_format: responseFormatField
      }),
      annotations: READ_ONLY
    },
    async (args, ctx) => {
      const data = await client().getPage<Obj>(
        "/v1/Core/Opportunities",
        {
          "filter.opportunityState": args.opportunity_state,
          "filter.opportunityStatusIds": args.status_ids,
          "filter.opportunityTagIds": args.tag_ids,
          ...createdUpdatedQuery(args)
        },
        args.page,
        args.page_size,
        ctx.mcpReq.signal
      );
      return pagedResult({ title: "Opportunities", data, format: args.response_format, renderItem: renderOpportunity, emptyMessage: "No opportunities match these filters." });
    }
  );
}
