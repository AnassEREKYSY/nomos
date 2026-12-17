import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  VERSION_NEUTRAL,
} from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import { type FastifyReply } from "fastify";
import { z } from "zod";
import { Cache } from "../../common/cache.module.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { isMetadataUrl } from "./client-metadata.js";
import { type AuthenticatedRequest, SessionGuard } from "../auth/session.guard.js";
import {
  OAuthError,
  OAuthService,
  authorizationServerMetadata,
  protectedResourceMetadata,
} from "./oauth.service.js";

/** Registration is open but cheap to abuse: a few per minute per address is plenty for a real app. */
const REGISTER_LIMIT = { rateLimit: { max: 10, timeWindow: "1 hour" } };
const TOKEN_LIMIT = { rateLimit: { max: 60, timeWindow: "1 minute" } };

async function answer(reply: FastifyReply, work: () => Promise<unknown>, status = 200): Promise<void> {
  // Tokens must never be cached by a proxy (RFC 6749 §5.1); the other answers here gain nothing from it either.
  reply.header("cache-control", "no-store");
  try {
    await reply.code(status).send(await work());
  } catch (error) {
    if (!(error instanceof OAuthError)) throw error;
    await reply.code(error.status).send({ error: error.code, error_description: error.description });
  }
}

/**
 * The endpoints an MCP client calls by itself, from its own servers: no cookie, no Origin header. They are exempt
 * from the origin check for that reason, and never read the session cookie.
 */
@Controller({ version: VERSION_NEUTRAL })
export class OAuthPublicController {
  constructor(private readonly oauth: OAuthService) {}

  @Get(".well-known/oauth-protected-resource")
  resourceMetadata() {
    return protectedResourceMetadata(this.oauth.urls.issuer);
  }

  @Get(".well-known/oauth-authorization-server")
  serverMetadata() {
    return authorizationServerMetadata(this.oauth.urls.issuer);
  }

  @Post("oauth/register")
  @RouteConfig(REGISTER_LIMIT)
  async register(@Body() body: unknown, @Res() reply: FastifyReply): Promise<void> {
    await answer(reply, () => this.oauth.register(isRecord(body) ? body : {}), 201);
  }

  @Post("oauth/token")
  @RouteConfig(TOKEN_LIMIT)
  async token(@Body() body: unknown, @Res() reply: FastifyReply): Promise<void> {
    await answer(reply, () => this.oauth.token(isRecord(body) ? body : {}));
  }

  /** RFC 7009: always 200, whether or not the token existed. */
  @Post("oauth/revoke")
  @RouteConfig(TOKEN_LIMIT)
  async revoke(@Body() body: unknown, @Res() reply: FastifyReply): Promise<void> {
    const token = isRecord(body) && typeof body.token === "string" ? body.token : "";
    await answer(reply, async () => {
      await this.oauth.revoke(token);
      return {};
    });
  }
}

const authorizeSchema = z.object({
  clientId: z.string().min(1).max(200),
  redirectUri: z.string().min(1).max(500),
  codeChallenge: z.string().max(200).default(""),
  codeChallengeMethod: z.string().max(20).default(""),
  state: z.string().max(1000).optional(),
  resource: z.string().max(500).optional(),
  decision: z.enum(["allow", "deny"]),
});

/** What the signed-in web app calls: the consent page and the connected-apps list on the profile page. */
@Controller({ path: "oauth", version: "1" })
@UseGuards(SessionGuard)
export class OAuthAccountController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly cache: Cache,
  ) {}

  @Get("clients/:clientId")
  async describe(
    @Req() request: AuthenticatedRequest,
    @Param("clientId") clientId: string,
    @Query("redirect_uri") redirectUri = "",
  ) {
    await this.capLookups(request.user.id, clientId);
    const client = await this.oauth.describe(clientId, redirectUri);
    if (!client) throw new NotFoundException("This app is unknown, or its address does not match");
    return client;
  }

  @Post("authorize")
  async authorize(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(authorizeSchema)) body: z.infer<typeof authorizeSchema>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.capLookups(request.user.id, body.clientId);
    await answer(reply, () =>
      body.decision === "allow" ? this.oauth.approve(request.user.id, body) : this.oauth.deny(body),
    );
  }

  /** Looking up an app by its metadata URL can make Nomos fetch that URL: capped per user, on every route. */
  private async capLookups(userId: string, clientId: string): Promise<void> {
    if (isMetadataUrl(clientId) && (await this.cache.count(`cimd:${userId}`, 600)) > 30) {
      throw new HttpException(
        { statusCode: 429, message: "Too many app lookups. Wait a few minutes and try again." },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  @Get("grants")
  async grants(@Req() request: AuthenticatedRequest) {
    return this.oauth.connectedApps(request.user.id);
  }

  @Delete("grants/:grantId")
  @HttpCode(204)
  async revoke(
    @Req() request: AuthenticatedRequest,
    @Param("grantId", ParseUUIDPipe) grantId: string,
  ): Promise<void> {
    if (!(await this.oauth.revokeGrant(request.user.id, grantId))) {
      throw new NotFoundException("This connected app was not found");
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
