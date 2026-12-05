import { Inject, Injectable } from "@nestjs/common";
import { type ResolvedRules, resolveRules } from "@nomos/shared";
import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { Cache } from "../../common/cache.module.js";
import { type DatabaseHandle } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { ruleSets } from "../../database/schema/index.js";

export interface RulesInForce {
  rules: ResolvedRules;
  ruleSetIds: string[];
}

const ONE_HOUR = 3_600;

/**
 * Resolves the rules in force for a country and a legal form on a date: the country layer, then the legal form
 * layer. Rule sets change a few times a year, so results are cached per scope and day.
 */
@Injectable()
export class RulesService {
  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    private readonly cache: Cache,
  ) {}

  inForce(countryCode: string, legalFormId: string, on: Date = new Date()): Promise<RulesInForce> {
    const day = on.toISOString().slice(0, 10);
    return this.cache.getOrSet(`rules:${countryCode}:${legalFormId}:${day}`, ONE_HOUR, () =>
      this.load(countryCode, legalFormId, day),
    );
  }

  private async load(countryCode: string, legalFormId: string, day: string): Promise<RulesInForce> {
    const rows = await this.database.db
      .select({ id: ruleSets.id, legalFormId: ruleSets.legalFormId, data: ruleSets.data })
      .from(ruleSets)
      .where(
        and(
          eq(ruleSets.countryCode, countryCode),
          isNull(ruleSets.regionId),
          or(isNull(ruleSets.legalFormId), eq(ruleSets.legalFormId, legalFormId)),
          lte(ruleSets.validFrom, day),
          or(isNull(ruleSets.validTo), gt(ruleSets.validTo, day)),
        ),
      )
      // Country layer (no legal form) first, then the legal form layer.
      .orderBy(asc(sql`${ruleSets.legalFormId} IS NOT NULL`));
    if (!rows.some((row) => row.legalFormId === null)) {
      throw new Error(`No rules in force for ${countryCode} on ${day}`);
    }
    return { rules: resolveRules(...rows.map((row) => row.data)), ruleSetIds: rows.map((row) => row.id) };
  }
}
