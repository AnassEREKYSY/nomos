import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import { type FastifyRequest } from "fastify";
import { sirenSchema } from "@nomos/shared";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { SessionGuard } from "../auth/session.guard.js";
import { hashSessionToken, SESSION_COOKIE } from "../auth/session-token.js";
import { type CountryView, type LegalFormView, ReferenceRepository } from "./reference.repository.js";
import { SirenClient, type SirenRecord } from "./siren.client.js";

@Controller({ path: "reference", version: "1" })
export class ReferenceController {
  constructor(
    private readonly reference: ReferenceRepository,
    private readonly siren: SirenClient,
  ) {}

  /** Available countries first, then the ones shown as "coming soon". */
  @Get("countries")
  countries(): Promise<CountryView[]> {
    return this.reference.listCountries();
  }

  @Get("countries/:code/legal-forms")
  async legalForms(@Param("code") code: string): Promise<LegalFormView[]> {
    const country = await this.reference.findCountry(code.toUpperCase());
    if (!country) throw new NotFoundException("Unknown country");
    return country.isAvailable ? this.reference.listLegalForms(country.code) : [];
  }

  /**
   * Signed-in users only, 20 lookups a minute per session: the endpoint must not become a free proxy that
   * burns the register's quota for everyone.
   */
  @Get("siren/:siren")
  @UseGuards(SessionGuard)
  @RouteConfig({
    rateLimit: {
      max: 20,
      timeWindow: "1 minute",
      // Keyed on the token's hash: the raw session token must never land in Redis.
      keyGenerator: (request: FastifyRequest) => {
        const token = request.cookies?.[SESSION_COOKIE];
        return token ? hashSessionToken(token) : request.ip;
      },
    },
  })
  async lookup(@Param("siren", new ZodValidationPipe(sirenSchema)) siren: string): Promise<SirenRecord> {
    const result = await this.siren.lookup(siren);
    if (result.status === "found") return result.record;
    if (result.status === "absent") throw new NotFoundException("No company found for this SIREN");
    throw new ServiceUnavailableException(
      "The company register is not answering. Fill in the details by hand.",
    );
  }
}
