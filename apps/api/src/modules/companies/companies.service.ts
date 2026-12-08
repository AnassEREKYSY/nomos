import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  type CompanyProfile,
  type CompanyProfileInput,
  type CompanySummary,
  type CreateCompanyInput,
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

  async create(userId: string, input: CreateCompanyInput): Promise<CreatedCompany> {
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

  async rulesFor(userId: string, companyId: string): Promise<ResolvedRules> {
    const company = await this.companies.findById(userId, companyId);
    if (!company) throw new NotFoundException("Company not found");
    const today = todayIn(company.timeZone);
    const regime = {
      countryCode: company.countryCode,
      legalFormId: company.legalFormId,
      vatLiable: isVatLiable(company.vatLiableFrom, today),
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

const isVatLiable = (from: string | null, today: string) => from !== null && from <= today;
