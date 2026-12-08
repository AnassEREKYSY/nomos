import { Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import {
  type DocumentParty,
  type OperationCategory,
  type ResolvedRules,
  applicableMentions,
  todayIn,
} from "@nomos/shared";
import { and, eq } from "drizzle-orm";
import { type Transaction } from "../../database/client.js";
import { clients, companies, countries, legalForms } from "../../database/schema/index.js";
import { effectiveLegalFormId } from "../companies/companies.repository.js";
import { RulesService, effectiveRegime } from "../rules/rules.service.js";

export type CompanyRow = typeof companies.$inferSelect & { legalFormShortName: string; timeZone: string };
export type ClientRow = typeof clients.$inferSelect;
export type DocumentKind = "quote" | "invoice" | "credit_note";

export interface IssueContext {
  company: CompanyRow;
  /** The legal date of the document, in the company's country. */
  today: string;
  rules: ResolvedRules;
  ruleSetIds: string[];
}

const IDENTIFIER_LABELS: Record<string, string> = { siren: "SIREN", rcsCity: "RCS" };

function addressLines(row: {
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
}): string[] {
  const cityLine = [row.postalCode, row.city].filter(Boolean).join(" ");
  return [row.addressLine1, row.addressLine2, cityLine].filter((line): line is string => Boolean(line));
}

function formatCapital(minor: number, currency: string): string {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency }).format(minor / 100);
}

/** The company as it will be printed: name with legal form, address, identifiers, capital. */
export function companyParty(company: CompanyRow): DocumentParty {
  const extra: string[] = [];
  if (company.shareCapitalMinor !== null) {
    extra.push(
      `${company.legalFormShortName} au capital de ${formatCapital(company.shareCapitalMinor, company.currency)}`,
    );
  }
  for (const [key, value] of Object.entries(company.identifiers)) {
    if (value) extra.push(`${IDENTIFIER_LABELS[key] ?? key} ${value}`);
  }
  if (company.vatNumber) extra.push(`TVA ${company.vatNumber}`);
  return {
    name: company.tradeName ? `${company.tradeName} (${company.legalName})` : company.legalName,
    addressLines: addressLines(company),
    vatNumber: company.vatNumber,
    identifiers: company.identifiers,
    extra,
  };
}

export function clientParty(client: ClientRow): DocumentParty {
  const extra: string[] = [];
  if (client.identifiers.siren) extra.push(`SIREN ${client.identifiers.siren}`);
  if (client.vatNumber) extra.push(`TVA ${client.vatNumber}`);
  return {
    name: client.name,
    addressLines: addressLines(client),
    vatNumber: client.vatNumber,
    identifiers: client.identifiers,
    extra,
  };
}

/** The mentions a document must carry: for its kind, and B2B-only ones only for a business client. */
export function mentionsFor(rules: ResolvedRules, kind: DocumentKind, client: ClientRow) {
  return applicableMentions(rules.mentions, kind, client.kind);
}

/** The category an invoice starts with: what the company said it mostly does. */
export function defaultOperationCategory(company: CompanyRow): OperationCategory | null {
  return company.activity === "sales" ? "goods" : company.activity === "services" ? "services" : null;
}

const COMPANY_FIELD_LABELS: Record<string, string> = {
  siren: "SIREN",
  rcsCity: "RCS city",
  address: "address",
  shareCapital: "share capital",
  vatNumber: "VAT number",
};

/**
 * Refuses to issue while the law's required details are missing, naming each one. A company can finish
 * onboarding without them, but no legal document goes out incomplete.
 */
export function assertIssuable(
  rules: ResolvedRules,
  company: CompanyRow,
  client: ClientRow,
  { checkClient = true } = {},
): void {
  const present = (field: string, row: CompanyRow | ClientRow): boolean => {
    if (field === "address") return Boolean(row.addressLine1 && row.postalCode && row.city);
    if (field === "name") return Boolean("legalName" in row ? row.legalName : row.name);
    if (field === "vatNumber") return Boolean(row.vatNumber);
    if (field === "shareCapital") return "shareCapitalMinor" in row && row.shareCapitalMinor !== null;
    // A national register number (SIREN…) is only asked of a client established in the company's country.
    if (!("legalName" in row) && row.addressCountryCode && row.addressCountryCode !== company.countryCode)
      return true;
    // A French business the user marked as having no SIREN (some associations) goes out without one.
    if (field === "siren" && row.identifiers.noSiren) return true;
    return Boolean(row.identifiers[field]);
  };
  const issues = [
    ...rules.company.requiredFields
      .filter((field) => !present(field, company))
      .map((field) => ({
        field: `company.${field}`,
        message: `Add your company's ${COMPANY_FIELD_LABELS[field] ?? field} before issuing`,
      })),
    ...(checkClient && client.kind === "business"
      ? rules.client.requiredFieldsB2b
          .filter((field) => !present(field, client))
          .map((field) => ({ field: `client.${field}`, message: `Add the client's ${field} before issuing` }))
      : []),
  ];
  if (issues.length > 0) {
    throw new UnprocessableEntityException({ message: "Some details are missing", issues });
  }
}

@Injectable()
export class DocumentContext {
  constructor(private readonly rulesService: RulesService) {}

  async company(tx: Transaction, companyId: string): Promise<CompanyRow> {
    const [row] = await tx
      .select({ company: companies, legalFormShortName: legalForms.shortName, timeZone: countries.timeZone })
      .from(companies)
      .innerJoin(countries, eq(countries.code, companies.countryCode))
      .innerJoin(legalForms, eq(legalForms.id, effectiveLegalFormId))
      .where(eq(companies.id, companyId));
    if (!row) throw new NotFoundException("Company not found");
    return { ...row.company, legalFormShortName: row.legalFormShortName, timeZone: row.timeZone };
  }

  /** The client, in this company only. An archived client keeps its documents but gets no new one. */
  async client(
    tx: Transaction,
    companyId: string,
    clientId: string,
    forNewDocument = true,
  ): Promise<ClientRow> {
    const [row] = await tx
      .select()
      .from(clients)
      .where(and(eq(clients.companyId, companyId), eq(clients.id, clientId)));
    if (!row) {
      throw new UnprocessableEntityException({
        message: "Choose a client",
        issues: [{ field: "clientId", message: "This client doesn't exist" }],
      });
    }
    if (forNewDocument && row.archivedAt) {
      throw new UnprocessableEntityException({
        message: "This client is archived",
        issues: [{ field: "clientId", message: "Restore this client to bill it" }],
      });
    }
    return row;
  }

  /**
   * Company, legal date and the rules in force on that date. A legal form change scheduled for today or earlier
   * already applies: the company row carries the form of that day, so the snapshot prints it.
   */
  async forIssue(tx: Transaction, companyId: string, now: Date = new Date()): Promise<IssueContext> {
    let company = await this.company(tx, companyId);
    const today = todayIn(company.timeZone, now);
    const regime = effectiveRegime(company, today);
    if (regime.legalFormId !== company.legalFormId) {
      const [form] = await tx
        .select({ shortName: legalForms.shortName })
        .from(legalForms)
        .where(eq(legalForms.id, regime.legalFormId));
      company = { ...company, legalFormId: regime.legalFormId, legalFormShortName: form?.shortName ?? "" };
    }
    const { rules, ruleSetIds } = await this.rulesService.forCompany(regime, today);
    return { company, today, rules, ruleSetIds };
  }
}
