import { Inject, Injectable, Logger } from "@nestjs/common";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type DocumentSummary,
  invoiceDraftSchema,
  invoiceListQuerySchema,
  invoiceStatuses,
  listQuerySchema,
  operationCategories,
  quoteDraftSchema,
  quoteListQuerySchema,
  quoteStatuses,
} from "@nomos/shared";
import { z } from "zod";
import { safeErrorText } from "../../common/safe-error.js";
import { ENV } from "../../config/config.module.js";
import { type Env } from "../../config/env.js";
import { ClientsRepository } from "../clients/clients.repository.js";
import { CompaniesRepository } from "../companies/companies.repository.js";
import { InvoicesService } from "../documents/invoices.service.js";
import { QuotesService } from "../documents/quotes.service.js";
import { OverviewService } from "../overview/overview.service.js";
import { ProductsRepository } from "../products/products.repository.js";

/** Shown to the user by the agent: what this server is for and the one thing it will never do. */
const INSTRUCTIONS =
  "Nomos holds the user's quotes, invoices, clients and products (French invoicing rules). Amounts are given in " +
  "euros, VAT rates in percent. You can read everything and create drafts. Issuing, sending, payments and " +
  "deleting stay in the Nomos app: after creating a draft, give the user its link so they review and issue it.";

const READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;
const DRAFT = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const companyId = z
  .string()
  .uuid()
  .optional()
  .describe("The company to use, from list_companies. Optional when the user has a single company.");

const lineSchema = z.object({
  description: z.string().min(1).max(500),
  quantity: z.number().positive().describe("e.g. 1, 2.5"),
  unit: z.string().max(30).optional().describe("e.g. jour, heure, forfait"),
  unit_price: z.number().min(0).describe("Price per unit, before VAT, in euros"),
  vat_rate: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe("VAT rate in percent, e.g. 20. Omit when not liable."),
});

const euros = (minor: number) => Math.round(minor) / 100;

function summary(doc: DocumentSummary) {
  return {
    id: doc.id,
    number: doc.number,
    kind: doc.kind,
    status: doc.status,
    overdue: doc.overdue,
    client: doc.clientName,
    issue_date: doc.issueDate,
    due_date: doc.dueDate,
    total: euros(doc.totalMinor),
    currency: doc.currency,
  };
}

function toLines(lines: z.infer<typeof lineSchema>[]) {
  return lines.map((line) => ({
    description: line.description,
    quantity: line.quantity,
    unit: line.unit ?? null,
    unitPriceMinor: Math.round(line.unit_price * 100),
    vatRateBp: Math.round((line.vat_rate ?? 0) * 100),
  }));
}

/** A refusal written for the agent: its message is safe to show as it is. */
class ToolError extends Error {}

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});
const failure = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

/** A refusal the agent can act on, without stack traces or internals. */
function readable(error: unknown): string {
  if (error instanceof z.ZodError) {
    return `Invalid input: ${error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`;
  }
  const response = (error as { getResponse?: () => unknown }).getResponse?.();
  const message = (response as { message?: unknown } | undefined)?.message;
  if (typeof message === "string") return message;
  if (Array.isArray(message)) return message.join("; ");
  return "Nomos could not do this. Try again, or do it in the app.";
}

/**
 * The tools an agent gets, built per request for one signed-in user. Every tool goes through the same services as
 * the web app, after the same membership check, so row-level security and the legal rules apply unchanged.
 */
@Injectable()
export class McpTools {
  constructor(
    private readonly companies: CompaniesRepository,
    private readonly overview: OverviewService,
    private readonly invoices: InvoicesService,
    private readonly quotes: QuotesService,
    private readonly clients: ClientsRepository,
    private readonly products: ProductsRepository,
    @Inject(ENV) private readonly env: Env,
  ) {}

  server(userId: string): McpServer {
    const server = new McpServer({ name: "nomos", version: "1.0.0" }, { instructions: INSTRUCTIONS });
    const link = (path: string) => `${this.env.WEB_ORIGIN}${path}`;

    /** The scope a tool works in: the named company if the user belongs to it, or their only company. */
    const scope = async (requested: string | undefined) => {
      if (requested) {
        if (!(await this.companies.findRole(userId, requested))) {
          throw new ToolError("You don't have access to this company");
        }
        return { companyId: requested, userId };
      }
      const all = await this.companies.listForUser(userId);
      const [only] = all;
      if (only && all.length === 1) return { companyId: only.id, userId };
      throw new ToolError(
        all.length === 0
          ? "This account has no company yet: create one in the Nomos app first"
          : "This account has several companies: call list_companies and pass company_id",
      );
    };

    const run =
      <A>(work: (args: A) => Promise<unknown>) =>
      async (args: A) => {
        try {
          return text(await work(args));
        } catch (error) {
          if (error instanceof ToolError) return failure(error.message);
          // Anything unexpected is logged here, and the agent only gets a generic sentence: no SQL, no stack.
          if (!(error instanceof z.ZodError) && !("getResponse" in (error as object))) {
            Logger.error(`MCP tool failed: ${safeErrorText(error)}`, "Mcp");
          }
          return failure(readable(error));
        }
      };

    server.registerTool(
      "list_companies",
      { title: "List companies", description: "The companies this account can use.", annotations: READ },
      run(async () =>
        (await this.companies.listForUser(userId)).map((company) => ({
          id: company.id,
          name: company.legalName,
          legal_form: company.legalFormName,
          country: company.countryCode,
          role: company.role,
        })),
      ),
    );

    server.registerTool(
      "get_overview",
      {
        title: "Money overview",
        description:
          "This year's cash received and invoiced, what is still owed, and the most overdue invoices (amounts in euros).",
        inputSchema: { company_id: companyId },
        annotations: READ,
      },
      run(async ({ company_id }: { company_id?: string }) => {
        const o = await this.overview.get(await scope(company_id));
        return {
          year: o.year,
          currency: o.currency,
          cash_in: euros(o.cashInMinor),
          invoiced_before_vat: euros(o.invoicedMinor),
          still_owed: euros(o.unpaidMinor),
          overdue: euros(o.overdueMinor),
          overdue_count: o.overdueCount,
          most_overdue: o.overdueInvoices.map((invoice) => ({
            id: invoice.id,
            number: invoice.number,
            client: invoice.clientName,
            due_date: invoice.dueDate,
            days_late: invoice.daysLate,
            amount_due: euros(invoice.amountDueMinor),
          })),
        };
      }),
    );

    server.registerTool(
      "list_invoices",
      {
        title: "List invoices",
        description:
          "Invoices and credit notes, newest first. Filter by status or search by client or number.",
        inputSchema: {
          company_id: companyId,
          status: z.array(z.enum(invoiceStatuses)).optional(),
          search: z.string().max(100).optional(),
          limit: z.number().int().min(1).max(100).optional(),
        },
        annotations: READ,
      },
      run(async (args: { company_id?: string; status?: string[]; search?: string; limit?: number }) => {
        const query = invoiceListQuerySchema.parse({
          status: args.status?.join(","),
          q: args.search,
          limit: args.limit ?? 25,
        });
        const page = await this.invoices.list(await scope(args.company_id), query);
        return page.items.map(summary);
      }),
    );

    server.registerTool(
      "get_invoice",
      {
        title: "Get an invoice",
        description: "One invoice with its lines, totals, payments and link in the app.",
        inputSchema: { company_id: companyId, invoice_id: z.string().uuid() },
        annotations: READ,
      },
      run(async ({ company_id, invoice_id }: { company_id?: string; invoice_id: string }) => ({
        ...(await this.invoices.get(await scope(company_id), invoice_id)),
        link: link(`/invoices/${invoice_id}`),
        note: "Amounts ending in Minor are in cents.",
      })),
    );

    server.registerTool(
      "list_quotes",
      {
        title: "List quotes",
        description: "Quotes, newest first. Filter by status or search by client or number.",
        inputSchema: {
          company_id: companyId,
          status: z.array(z.enum(quoteStatuses)).optional(),
          search: z.string().max(100).optional(),
          limit: z.number().int().min(1).max(100).optional(),
        },
        annotations: READ,
      },
      run(async (args: { company_id?: string; status?: string[]; search?: string; limit?: number }) => {
        const query = quoteListQuerySchema.parse({
          status: args.status?.join(","),
          q: args.search,
          limit: args.limit ?? 25,
        });
        const page = await this.quotes.list(await scope(args.company_id), query);
        return page.items.map(summary);
      }),
    );

    server.registerTool(
      "get_quote",
      {
        title: "Get a quote",
        description: "One quote with its lines, totals and link in the app.",
        inputSchema: { company_id: companyId, quote_id: z.string().uuid() },
        annotations: READ,
      },
      run(async ({ company_id, quote_id }: { company_id?: string; quote_id: string }) => ({
        ...(await this.quotes.get(await scope(company_id), quote_id)),
        link: link(`/quotes/${quote_id}`),
        note: "Amounts ending in Minor are in cents.",
      })),
    );

    server.registerTool(
      "search_clients",
      {
        title: "Find clients",
        description: "Clients by name. Use the id to create a quote or an invoice.",
        inputSchema: { company_id: companyId, search: z.string().max(100).optional() },
        annotations: READ,
      },
      run(async ({ company_id, search }: { company_id?: string; search?: string }) => {
        const page = await this.clients.list(
          await scope(company_id),
          listQuerySchema.parse({ q: search, limit: 25 }),
        );
        return page.items.map((client) => ({
          id: client.id,
          name: client.name,
          kind: client.kind,
          email: client.email,
          city: client.city,
        }));
      }),
    );

    server.registerTool(
      "list_products",
      {
        title: "List products and services",
        description: "The saved products and services with their prices (euros, before VAT) and VAT rates.",
        inputSchema: { company_id: companyId, search: z.string().max(100).optional() },
        annotations: READ,
      },
      run(async ({ company_id, search }: { company_id?: string; search?: string }) => {
        const page = await this.products.list(
          await scope(company_id),
          listQuerySchema.parse({ q: search, limit: 50 }),
        );
        return page.items.map((product) => ({
          id: product.id,
          name: product.name,
          unit: product.unit,
          unit_price: euros(product.unitPriceMinor),
          vat_rate: product.vatRateBp / 100,
        }));
      }),
    );

    server.registerTool(
      "create_draft_quote",
      {
        title: "Create a draft quote",
        description:
          "Creates a quote as a draft. Nothing is sent: the user reviews and sends it in the app, from the returned link.",
        inputSchema: {
          company_id: companyId,
          client_id: z.string().uuid().describe("From search_clients"),
          lines: z.array(lineSchema).min(1).max(50),
          validity_days: z.number().int().min(1).max(365).optional(),
          notes: z.string().max(2000).optional().describe("Printed on the quote"),
        },
        annotations: DRAFT,
      },
      run(
        async (args: {
          company_id?: string;
          client_id: string;
          lines: z.infer<typeof lineSchema>[];
          validity_days?: number;
          notes?: string;
        }) => {
          const input = quoteDraftSchema.parse({
            clientId: args.client_id,
            validityDays: args.validity_days ?? null,
            notes: args.notes ?? null,
            lines: toLines(args.lines),
          });
          const quote = await this.quotes.createDraft(await scope(args.company_id), input);
          return {
            id: quote.id,
            status: quote.status,
            total: euros(quote.totalMinor),
            link: link(`/quotes/${quote.id}`),
          };
        },
      ),
    );

    server.registerTool(
      "create_draft_invoice",
      {
        title: "Create a draft invoice",
        description:
          "Creates an invoice as a draft. It gets its legal number only when the user issues it in the app, from the returned link.",
        inputSchema: {
          company_id: companyId,
          client_id: z.string().uuid().describe("From search_clients"),
          lines: z.array(lineSchema).min(1).max(50),
          operation_category: z
            .enum(operationCategories)
            .optional()
            .describe("What the invoice bills; defaults to the company's activity"),
          payment_term_days: z.number().int().min(0).max(365).optional(),
          notes: z.string().max(2000).optional().describe("Printed on the invoice"),
        },
        annotations: DRAFT,
      },
      run(
        async (args: {
          company_id?: string;
          client_id: string;
          lines: z.infer<typeof lineSchema>[];
          operation_category?: (typeof operationCategories)[number];
          payment_term_days?: number;
          notes?: string;
        }) => {
          const input = invoiceDraftSchema.parse({
            clientId: args.client_id,
            operationCategory: args.operation_category ?? null,
            paymentTermDays: args.payment_term_days ?? null,
            notes: args.notes ?? null,
            lines: toLines(args.lines),
          });
          const invoice = await this.invoices.createDraft(await scope(args.company_id), input);
          return {
            id: invoice.id,
            status: invoice.status,
            total: euros(invoice.totalMinor),
            link: link(`/invoices/${invoice.id}`),
          };
        },
      ),
    );

    return server;
  }
}
