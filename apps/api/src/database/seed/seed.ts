import { and, eq, isNull } from "drizzle-orm";
import { type Database } from "../client.js";
import { countries, legalForms, ruleSets } from "../schema/index.js";
import {
  comingSoonCountries,
  FRANCE_SOURCES,
  FRANCE_VALID_FROM,
  franceCountryRules,
  franceLegalForms,
} from "./france.js";

/** Idempotent: safe to run on every deploy. Inserts missing reference data, never overwrites history. */
export async function seedReferenceData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(countries)
      .values([
        {
          code: "FR",
          name: "France",
          defaultCurrency: "EUR",
          defaultLocale: "fr-FR",
          timeZone: "Europe/Paris",
          hasRegions: false,
          isAvailable: true,
        },
        ...comingSoonCountries.map((c) => ({ ...c, isAvailable: false })),
      ])
      .onConflictDoNothing();

    await tx
      .insert(ruleSets)
      .values({
        countryCode: "FR",
        validFrom: FRANCE_VALID_FROM,
        data: franceCountryRules,
        sources: FRANCE_SOURCES,
      })
      .onConflictDoNothing();

    for (const form of franceLegalForms) {
      const [row] = await tx
        .insert(legalForms)
        .values({
          countryCode: "FR",
          code: form.code,
          name: form.name,
          shortName: form.shortName,
          category: form.category,
          sortOrder: form.sortOrder,
        })
        .onConflictDoUpdate({
          target: [legalForms.countryCode, legalForms.code],
          set: { name: form.name, shortName: form.shortName, sortOrder: form.sortOrder },
        })
        .returning({ id: legalForms.id });
      if (!row) throw new Error(`Legal form ${form.code} was not saved`);

      const existing = await tx
        .select({ id: ruleSets.id })
        .from(ruleSets)
        .where(
          and(
            eq(ruleSets.legalFormId, row.id),
            eq(ruleSets.validFrom, FRANCE_VALID_FROM),
            isNull(ruleSets.regionId),
          ),
        );
      if (existing.length === 0) {
        await tx.insert(ruleSets).values({
          countryCode: "FR",
          legalFormId: row.id,
          validFrom: FRANCE_VALID_FROM,
          data: form.rules,
          sources: FRANCE_SOURCES,
        });
      }
    }
  });
}
