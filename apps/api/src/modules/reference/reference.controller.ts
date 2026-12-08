import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import { type FastifyRequest } from "fastify";
import { sirenSchema } from "@nomos/shared";
import { Cache } from "../../common/cache.module.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { type AuthenticatedRequest, SessionGuard } from "../auth/session.guard.js";
import { hashSessionToken, SESSION_COOKIE } from "../auth/session-token.js";
import { type CountryView, type LegalFormView, ReferenceRepository } from "./reference.repository.js";
import { SirenClient, type SirenRecord } from "./siren.client.js";

/**
 * Per account, on top of the per-session rate limit: signing in again gives a new session, never a new allowance.
 * A real company setup needs a handful of lookups; this leaves room for typos.
 */
export const SIREN_LOOKUPS_PER_DAY = 50;

@Controller({ path: "reference", version: "1" })
export class ReferenceController {
  constructor(
    private readonly reference: ReferenceRepository,
    private readonly siren: SirenClient,
    private readonly cache: Cache,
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
  async lookup(
    @Req() request: AuthenticatedRequest,
    @Param("siren", new ZodValidationPipe(sirenSchema)) siren: string,
  ): Promise<SirenRecord> {
    const used = await this.cache.count(`quota:siren:${request.user.id}`, 24 * 60 * 60);
    if (used > SIREN_LOOKUPS_PER_DAY) {
      throw new HttpException(
        "That's a lot of company lookups for one day. Fill in the details by hand.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const result = await this.siren.lookup(siren);
    if (result.status === "found") return result.record;
    if (result.status === "absent") throw new NotFoundException("No company found for this SIREN");
    throw new ServiceUnavailableException(
      "The company register is not answering. Fill in the details by hand.",
    );
  }
}
