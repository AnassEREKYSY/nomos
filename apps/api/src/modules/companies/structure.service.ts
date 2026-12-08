import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  type CompanyActivity,
  type CompanyStructure,
  type ScheduleLegalFormInput,
  type ScheduleVatInput,
  type StructureChange,
  todayIn,
} from "@nomos/shared";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type DatabaseHandle, type Transaction, withTenant } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import {
  companies,
  countries,
  legalForms,
  products,
  structureChanges,
  users,
} from "../../database/schema/index.js";
import { ReferenceRepository } from "../reference/reference.repository.js";
import { RulesService, effectiveRegime } from "../rules/rules.service.js";

/** How far ahead a change can be scheduled: past the next 1 January, with room for a late decision. */
const MAX_DAYS_AHEAD = 730;

const fromLegalForm = alias(legalForms, "from_legal_form");
const toLegalForm = alias(legalForms, "to_legal_form");

/**
 * Changes to the structure of a business that keep its legal person and SIREN: starting to charge VAT, and moving
 * to another legal form of the same category (micro → EI au réel, SARL → SAS). Each takes effect on a date, today or
 * later: documents already issued keep what they printed, and the numbering continues.
 */
@Injectable()
export class StructureService {
  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    private readonly rules: RulesService,
    private readonly reference: ReferenceRepository,
  ) {}

  get(userId: string, companyId: string): Promise<CompanyStructure> {
    return withTenant(this.database.db, { companyId, userId }, async (tx) => {
      const company = await this.load(tx, companyId);
      const today = todayIn(company.timeZone);
      const regime = effectiveRegime(company, today);
      const forms = await this.reference.listLegalForms(company.countryCode);
      const current = forms.find((f) => f.id === regime.legalFormId);
      if (!current) throw new NotFoundException("Company type not found");
      const byDefault = await this.rules.forCompany({ ...regime, vatLiable: false }, today);
      const scheduled =
        company.nextLegalFormId && company.nextLegalFormFrom && company.nextLegalFormFrom > today
          ? forms.find((f) => f.id === company.nextLegalFormId)
          : undefined;
      const [withoutVat] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(products)
        .where(
          and(eq(products.companyId, companyId), eq(products.vatRateBp, 0), isNull(products.archivedAt)),
        );

      const option = (f: (typeof forms)[number]) => ({ code: f.code, shortName: f.shortName, name: f.name });
      return {
        today,
        legalForm: { ...option(current), category: current.category },
        activity: company.activity,
        vatCharged: byDefault.rules.vat.charged || regime.vatLiable,
        vatLiableFrom: company.vatLiableFrom,
        canStartVat: !byDefault.rules.vat.charged && company.vatLiableFrom === null,
        next:
          scheduled && company.nextLegalFormFrom
            ? { legalForm: option(scheduled), from: company.nextLegalFormFrom }
            : null,
        legalFormOptions: forms
          .filter((f) => f.category === current.category && f.id !== current.id)
          .map(option),
        earliestFrom: today,
        hasVatNumber: Boolean(company.vatNumber),
        vatOnDebits: company.vatOnDebits,
        productsWithoutVat: withoutVat?.count ?? 0,
        history: await this.history(tx, companyId),
      };
    });
  }

  async setVatOnDebits(userId: string, companyId: string, enabled: boolean): Promise<void> {
    await withTenant(this.database.db, { companyId, userId }, (tx) =>
      tx.update(companies).set({ vatOnDebits: enabled }).where(eq(companies.id, companyId)),
    );
  }

  async setActivity(userId: string, companyId: string, activity: CompanyActivity): Promise<void> {
    await withTenant(this.database.db, { companyId, userId }, (tx) =>
      tx.update(companies).set({ activity }).where(eq(companies.id, companyId)),
    );
  }

  /**
   * VAT from a date. Allowed while the legal form doesn't charge VAT by default and VAT isn't charged yet; a date
   * still to come can be moved. With `applyStandardRate`, products and draft lines at 0 % take the country's standard
   * rate now: a draft keeps its rates and only charges them from the VAT date, so nothing is charged early.
   */
  scheduleVat(userId: string, companyId: string, input: ScheduleVatInput): Promise<void> {
    return withTenant(this.database.db, { companyId, userId }, async (tx) => {
      const company = await this.load(tx, companyId, true);
      const today = todayIn(company.timeZone);
      checkDate(input.from, today);
      const regime = effectiveRegime(company, today);
      const byDefault = await this.rules.forCompany({ ...regime, vatLiable: false }, today);
      if (byDefault.rules.vat.charged) throw new ConflictException("Your company type already charges VAT");
      if (regime.vatLiable) throw new ConflictException("You already charge VAT");

      await tx.update(companies).set({ vatLiableFrom: input.from }).where(eq(companies.id, companyId));
      if (input.applyStandardRate) {
        const standard = byDefault.country.vat.rates.find(
          (r) => r.code === byDefault.country.vat.defaultRateCode,
        );
        if (standard && standard.rateBp > 0) await this.applyRate(tx, companyId, standard.rateBp);
      }
      await tx
        .insert(structureChanges)
        .values({ companyId, kind: "vat", effectiveOn: input.from, changedBy: userId });
    });
  }

  /** Cancels VAT that hasn't started yet. Once it has, it stays: the documents issued since charged it. */
  cancelVat(userId: string, companyId: string): Promise<void> {
    return withTenant(this.database.db, { companyId, userId }, async (tx) => {
      const company = await this.load(tx, companyId, true);
      const today = todayIn(company.timeZone);
      if (company.vatLiableFrom === null || company.vatLiableFrom <= today) {
        throw new ConflictException("There is no VAT start to cancel");
      }
      await tx.update(companies).set({ vatLiableFrom: null }).where(eq(companies.id, companyId));
      await tx
        .insert(structureChanges)
        .values({ companyId, kind: "cancelled", effectiveOn: company.vatLiableFrom, changedBy: userId });
    });
  }

  /**
   * Another legal form of the same category, from a date. Today applies it at once; a later date is kept as the
   * next form and applies on that day without anything to run (see effectiveRegime).
   */
  scheduleLegalForm(userId: string, companyId: string, input: ScheduleLegalFormInput): Promise<void> {
    return withTenant(this.database.db, { companyId, userId }, async (tx) => {
      const company = await this.load(tx, companyId, true);
      const today = todayIn(company.timeZone);
      checkDate(input.from, today);
      const currentId = effectiveRegime(company, today).legalFormId;
      const forms = await this.reference.listLegalForms(company.countryCode);
      const current = forms.find((f) => f.id === currentId);
      const target = forms.find((f) => f.code === input.legalFormCode);
      if (!current || !target) throw new BadRequestException("Unknown company type for this country");
      if (target.id === current.id) throw new ConflictException("That is already your company type");
      if (target.category !== current.category) {
        throw new BadRequestException(
          "Moving between an individual business and a company creates a new legal person, with a new SIREN: start a new company instead",
        );
      }
      const applyNow = input.from === today;
      await tx
        .update(companies)
        .set(
          applyNow
            ? { legalFormId: target.id, nextLegalFormId: null, nextLegalFormFrom: null }
            : { legalFormId: current.id, nextLegalFormId: target.id, nextLegalFormFrom: input.from },
        )
        .where(eq(companies.id, companyId));
      await tx.insert(structureChanges).values({
        companyId,
        kind: "legal_form",
        fromLegalFormId: current.id,
        toLegalFormId: target.id,
        effectiveOn: input.from,
        changedBy: userId,
      });
    });
  }

  cancelLegalForm(userId: string, companyId: string): Promise<void> {
    return withTenant(this.database.db, { companyId, userId }, async (tx) => {
      const company = await this.load(tx, companyId, true);
      const today = todayIn(company.timeZone);
      if (!company.nextLegalFormId || !company.nextLegalFormFrom || company.nextLegalFormFrom <= today) {
        throw new ConflictException("There is no scheduled change to cancel");
      }
      await tx
        .update(companies)
        .set({ nextLegalFormId: null, nextLegalFormFrom: null })
        .where(eq(companies.id, companyId));
      await tx.insert(structureChanges).values({
        companyId,
        kind: "cancelled",
        fromLegalFormId: company.legalFormId,
        toLegalFormId: company.nextLegalFormId,
        effectiveOn: company.nextLegalFormFrom,
        changedBy: userId,
      });
    });
  }

  /** The company row, locked when about to change it, so two changes at once can't interleave. */
  private async load(tx: Transaction, companyId: string, forUpdate = false) {
    const query = tx
      .select({
        countryCode: companies.countryCode,
        legalFormId: companies.legalFormId,
        nextLegalFormId: companies.nextLegalFormId,
        nextLegalFormFrom: companies.nextLegalFormFrom,
        vatLiableFrom: companies.vatLiableFrom,
        activity: companies.activity,
        vatNumber: companies.vatNumber,
        vatOnDebits: companies.vatOnDebits,
        timeZone: countries.timeZone,
      })
      .from(companies)
      .innerJoin(countries, eq(countries.code, companies.countryCode))
      .where(eq(companies.id, companyId));
    const [row] = forUpdate ? await query.for("update", { of: companies }) : await query;
    if (!row) throw new NotFoundException("Company not found");
    return row;
  }

  /** Products and the lines of drafts still at 0 % take the rate. Issued documents are never touched. */
  private async applyRate(tx: Transaction, companyId: string, rateBp: number): Promise<void> {
    await tx
      .update(products)
      .set({ vatRateBp: rateBp })
      .where(and(eq(products.companyId, companyId), eq(products.vatRateBp, 0)));
    for (const [lines, documents] of [
      ["quote_lines", "quotes"],
      ["invoice_lines", "invoices"],
    ] as const) {
      await tx.execute(sql`
        UPDATE ${sql.identifier(lines)} l SET vat_rate_bp = ${rateBp}
        FROM ${sql.identifier(documents)} d
        WHERE d.id = l.${sql.identifier(documents === "quotes" ? "quote_id" : "invoice_id")}
          AND d.company_id = ${companyId} AND d.status = 'draft' AND l.vat_rate_bp = 0`);
    }
  }

  private async history(tx: Transaction, companyId: string): Promise<StructureChange[]> {
    const rows = await tx
      .select({
        kind: structureChanges.kind,
        fromLegalForm: fromLegalForm.shortName,
        toLegalForm: toLegalForm.shortName,
        effectiveOn: structureChanges.effectiveOn,
        createdAt: structureChanges.createdAt,
        byName: users.fullName,
      })
      .from(structureChanges)
      .leftJoin(fromLegalForm, eq(fromLegalForm.id, structureChanges.fromLegalFormId))
      .leftJoin(toLegalForm, eq(toLegalForm.id, structureChanges.toLegalFormId))
      .leftJoin(users, eq(users.id, structureChanges.changedBy))
      .where(eq(structureChanges.companyId, companyId))
      .orderBy(desc(structureChanges.createdAt))
      .limit(50);
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
  }
}

function checkDate(from: string, today: string): void {
  if (from < today) {
    throw new BadRequestException(
      "Pick today or a later date: documents already issued keep what they printed",
    );
  }
  const latest = new Date(`${today}T12:00:00Z`);
  latest.setUTCDate(latest.getUTCDate() + MAX_DAYS_AHEAD);
  if (from > latest.toISOString().slice(0, 10))
    throw new BadRequestException("Pick a date within the next two years");
}
