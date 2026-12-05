import { Inject, Injectable } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import { type DatabaseHandle } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { countries, legalForms } from "../../database/schema/index.js";

export interface CountryView {
  code: string;
  name: string;
  defaultCurrency: string;
  isAvailable: boolean;
}

export interface LegalFormView {
  id: string;
  code: string;
  name: string;
  shortName: string;
  category: "individual" | "company";
}

@Injectable()
export class ReferenceRepository {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  listCountries(): Promise<CountryView[]> {
    return this.database.db
      .select({
        code: countries.code,
        name: countries.name,
        defaultCurrency: countries.defaultCurrency,
        isAvailable: countries.isAvailable,
      })
      .from(countries)
      .orderBy(asc(countries.isAvailable), asc(countries.name))
      .then((rows) => [...rows.filter((c) => c.isAvailable), ...rows.filter((c) => !c.isAvailable)]);
  }

  async findCountry(code: string): Promise<CountryView | null> {
    const rows = await this.database.db
      .select({
        code: countries.code,
        name: countries.name,
        defaultCurrency: countries.defaultCurrency,
        isAvailable: countries.isAvailable,
      })
      .from(countries)
      .where(eq(countries.code, code));
    return rows[0] ?? null;
  }

  listLegalForms(countryCode: string): Promise<LegalFormView[]> {
    return this.database.db
      .select({
        id: legalForms.id,
        code: legalForms.code,
        name: legalForms.name,
        shortName: legalForms.shortName,
        category: legalForms.category,
      })
      .from(legalForms)
      .where(eq(legalForms.countryCode, countryCode))
      .orderBy(asc(legalForms.sortOrder));
  }
}
