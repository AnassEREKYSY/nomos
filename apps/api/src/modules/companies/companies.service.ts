import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  type CompanyProfile,
  type CompanyProfileInput,
  type CompanySummary,
  type CreateCompanyInput,
  type CreatedSuccessor,
  type SuccessorInput,
  type ResolvedRules,
  sirenSchema,
  todayIn,
} from "@nomos/shared";
import { ReferenceRepository } from "../reference/reference.repository.js";
import { RulesService } from "../rules/rules.service.js";
import { CompaniesRepository } from "./companies.repository.js";

export interface CreatedCompany {
  id: string;
  /** Fields the rules require before a document can be issued. Onboarding can finish without them. */
  missingFields: string[];
}

@Injectable()
export class CompaniesService {
  constructor(
    private readonly companies: CompaniesRepository,
    private readonly reference: ReferenceRepository,
    private readonly rules: RulesService,
  ) {}

  /**
   * A person runs a few businesses, not hundreds: past this, creating companies is a script, and each one opens
   * its own numbering, sequences and reminder allowance.
   */
  private async assertBelowCap(userId: string): Promise<void> {
    if ((await this.companies.ownedCount(userId)) >= MAX_OWNED_COMPANIES) {
      throw new ConflictException(
        `You already own ${MAX_OWNED_COMPANIES} companies, the most one account can have`,
      );
    }
  }

  async create(userId: string, input: CreateCompanyInput): Promise<CreatedCompany> {
    await this.assertBelowCap(userId);
    const country = await this.reference.findCountry(input.countryCode);
    if (!country?.isAvailable) throw new BadRequestException("This country is not available yet");
    const legalForm = (await this.reference.listLegalForms(country.code)).find(
      (f) => f.code === input.legalFormCode,
    );
    if (!legalForm) throw new BadRequestException("Unknown company type for this country");
    if (country.code === "FR" && input.identifiers.siren !== undefined) {
      const siren = sirenSchema.safeParse(input.identifiers.siren);
      if (!siren.success) throw new BadRequestException("This SIREN number is not valid");
      input.identifiers.siren = siren.data;
    }
    const { rules } = await this.rules.inForce(country.code, legalForm.id);
    const id = await this.companies.createWithOwner(userId, legalForm.id, country.defaultCurrency, input);
    return { id, missingFields: missingFields(rules, input) };
  }

  list(userId: string): Promise<CompanySummary[]> {
    return this.companies.listForUser(userId);
  }

  async profile(userId: string, companyId: string): Promise<CompanyProfile> {
    const row = await this.companies.profile(userId, companyId);
    if (!row) throw new NotFoundException("Company not found");
    const { company } = row;
    const today = todayIn(row.timeZone);
    const { rules } = await this.rules.forCompany(
      {
        countryCode: company.countryCode,
        legalFormId: row.legalFormId,
        vatLiable: isVatLiable(company.vatLiableFrom, today),
        vatOnDebits: company.vatOnDebits,
      },
      today,
    );
    return {
      id: company.id,
      countryCode: company.countryCode,
      legalFormCode: row.legalFormCode,
      legalFormName: row.legalFormName,
      currency: company.currency,
      legalName: company.legalName,
      tradeName: company.tradeName,
      identifiers: company.identifiers,
      vatNumber: company.vatNumber,
      shareCapitalMinor: company.shareCapitalMinor,
      addressLine1: company.addressLine1,
      addressLine2: company.addressLine2,
      postalCode: company.postalCode,
      city: company.city,
      email: company.email,
      phone: company.phone,
      missingFields: missingFields(rules, {
        ...company,
        countryCode: company.countryCode,
        legalFormCode: row.legalFormCode,
        tradeName: company.tradeName ?? undefined,
        vatNumber: company.vatNumber ?? undefined,
        shareCapitalMinor: company.shareCapitalMinor ?? undefined,
        addressLine1: company.addressLine1 ?? undefined,
        addressLine2: company.addressLine2 ?? undefined,
        postalCode: company.postalCode ?? undefined,
        city: company.city ?? undefined,
        email: company.email ?? undefined,
        phone: company.phone ?? undefined,
      }),
    };
  }

  async updateProfile(
    userId: string,
    companyId: string,
    input: CompanyProfileInput,
  ): Promise<CompanyProfile> {
    const current = await this.companies.profile(userId, companyId);
    if (!current) throw new NotFoundException("Company not found");
    if (current.company.countryCode === "FR" && input.identifiers.siren !== undefined) {
      const siren = sirenSchema.safeParse(input.identifiers.siren);
      if (!siren.success) throw new BadRequestException("This SIREN number is not valid");
      input.identifiers.siren = siren.data;
    }
    await this.companies.updateProfile(userId, companyId, input);
    return this.profile(userId, companyId);
  }

  /**
   * A new company that continues this one: a new legal person, so a new SIREN, its own numbering and its own
   * rules. The current company is left untouched: its documents, payments and reminders carry on.
   */
  async successor(userId: string, companyId: string, input: SuccessorInput): Promise<CreatedSuccessor> {
    const current = await this.companies.profile(userId, companyId);
    if (!current) throw new NotFoundException("Company not found");
    await this.assertBelowCap(userId);
    const countryCode = current.company.countryCode;
    const legalForm = (await this.reference.listLegalForms(countryCode)).find(
      (f) => f.code === input.legalFormCode,
    );
    if (!legalForm) throw new BadRequestException("Unknown company type for this country");
    if (countryCode === "FR" && input.identifiers.siren !== undefined) {
      const siren = sirenSchema.safeParse(input.identifiers.siren);
      if (!siren.success) throw new BadRequestException("This SIREN number is not valid");
      input.identifiers.siren = siren.data;
    }
    if (input.identifiers.siren && input.identifiers.siren === current.company.identifiers.siren) {
      throw new BadRequestException(
        "A new company has its own SIREN. Keeping the same one? Change the company type in Business structure instead.",
      );
    }
    if (input.identifiers.siren && (await this.companies.sirenInUseByUser(userId, input.identifiers.siren))) {
      throw new ConflictException("One of your companies already has this SIREN");
    }
    const today = todayIn(current.timeZone);
    const { rules, country } = await this.rules.forCompany(
      { countryCode, legalFormId: legalForm.id, vatLiable: false },
      today,
    );
    const standard = country.vat.rates.find((r) => r.code === country.vat.defaultRateCode)?.rateBp ?? 0;
    const created = await this.companies.createSuccessor(userId, companyId, legalForm.id, input, (rateBp) =>
      input.applyStandardRate && rules.vat.charged && rateBp === 0 ? standard : rateBp,
    );
    const contact = created.address;
    return {
      id: created.id,
      copiedClients: created.copiedClients,
      copiedProducts: created.copiedProducts,
      missingFields: missingFields(rules, {
        countryCode,
        legalFormCode: legalForm.code,
        legalName: input.legalName,
        identifiers: input.identifiers,
        vatNumber: input.vatNumber,
        shareCapitalMinor: input.shareCapitalMinor,
        addressLine1: contact.addressLine1 ?? undefined,
        postalCode: contact.postalCode ?? undefined,
        city: contact.city ?? undefined,
      }),
    };
  }

  async rulesFor(userId: string, companyId: string): Promise<ResolvedRules> {
    const company = await this.companies.findById(userId, companyId);
    if (!company) throw new NotFoundException("Company not found");
    const today = todayIn(company.timeZone);
    const regime = {
      countryCode: company.countryCode,
      legalFormId: company.legalFormId,
      vatLiable: isVatLiable(company.vatLiableFrom, today),
      vatOnDebits: company.vatOnDebits,
    };
    return (await this.rules.forCompany(regime, today)).rules;
  }
}

/** Maps the rules' required field names onto the company form. */
export function missingFields(rules: ResolvedRules, input: CreateCompanyInput): string[] {
  const present: Record<string, boolean> = {
    address: Boolean(input.addressLine1 && input.postalCode && input.city),
    vatNumber: Boolean(input.vatNumber),
    shareCapital: input.shareCapitalMinor !== undefined,
  };
  return rules.company.requiredFields.filter(
    (field) => !(present[field] ?? Boolean(input.identifiers[field])),
  );
}

/** Companies one account can own. */
export const MAX_OWNED_COMPANIES = 10;

const isVatLiable = (from: string | null, today: string) => from !== null && from <= today;
