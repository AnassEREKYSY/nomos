import { Injectable, Logger } from "@nestjs/common";
import { Cache } from "../../common/cache.module.js";

export interface SirenRecord {
  siren: string;
  legalName: string;
  addressLine1: string | null;
  postalCode: string | null;
  city: string | null;
}

/** Public, free and keyless French company register API run by the State (api.gouv.fr). */
const ENDPOINT = "https://recherche-entreprises.api.gouv.fr/search";

/**
 * Looks a SIREN up to pre-fill the company form. Best effort: a slow or failing register never blocks
 * onboarding, the user just types the details.
 */
@Injectable()
export class SirenClient {
  private readonly logger = new Logger(SirenClient.name);

  constructor(private readonly cache: Cache) {}

  lookup(siren: string): Promise<SirenRecord | null> {
    return this.cache.getOrSet(`siren:${siren}`, 86_400, () => this.fetchRecord(siren));
  }

  private async fetchRecord(siren: string): Promise<SirenRecord | null> {
    try {
      const response = await fetch(`${ENDPOINT}?q=${encodeURIComponent(siren)}&page=1&per_page=1`, {
        signal: AbortSignal.timeout(3_000),
        headers: { accept: "application/json" },
      });
      if (!response.ok) return null;
      const body = (await response.json()) as {
        results?: {
          siren?: string;
          nom_raison_sociale?: string;
          nom_complet?: string;
          siege?: {
            numero_voie?: string;
            type_voie?: string;
            libelle_voie?: string;
            code_postal?: string;
            libelle_commune?: string;
          };
        }[];
      };
      const hit = body.results?.find((result) => result.siren === siren);
      if (!hit) return null;
      const street = [hit.siege?.numero_voie, hit.siege?.type_voie, hit.siege?.libelle_voie]
        .filter(Boolean)
        .join(" ");
      return {
        siren,
        legalName: hit.nom_raison_sociale ?? hit.nom_complet ?? "",
        addressLine1: street || null,
        postalCode: hit.siege?.code_postal ?? null,
        city: hit.siege?.libelle_commune ?? null,
      };
    } catch (error) {
      this.logger.warn(`SIREN lookup failed: ${String(error)}`);
      return null;
    }
  }
}
