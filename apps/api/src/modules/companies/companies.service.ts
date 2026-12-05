import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { type CompanySummary, type CreateCompanyInput, type ResolvedRules, sirenSchema } from "@nomos/shared";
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

  async rulesFor(userId: string, companyId: string): Promise<ResolvedRules> {
    const company = await this.companies.findById(userId, companyId);
    if (!company) throw new NotFoundException("Company not found");
    return (await this.rules.inForce(company.countryCode, company.legalFormId)).rules;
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
