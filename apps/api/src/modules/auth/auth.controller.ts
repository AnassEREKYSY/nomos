import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UseGuards } from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import {
  type EmailTokenInput,
  emailTokenSchema,
  type Me,
  type SessionUser,
  type SignInInput,
  type SignUpInput,
  signInSchema,
  signUpSchema,
} from "@nomos/shared";
import { type FastifyReply, type FastifyRequest } from "fastify";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { ENV } from "../../config/config.module.js";
import { type Env } from "../../config/env.js";
import { AuthService, type ClientInfo, type IssuedSession } from "./auth.service.js";
import { type AuthenticatedRequest, SessionGuard } from "./session.guard.js";
import { SESSION_COOKIE } from "./session-token.js";

/** Brute-force limits per IP, on top of the per-account lockout. */
const SIGN_IN_LIMIT = { rateLimit: { max: 10, timeWindow: "1 minute" } };
const SIGN_UP_LIMIT = { rateLimit: { max: 5, timeWindow: "1 minute" } };
/** Email links: a token is 256 bits, so guessing is hopeless; the limit only keeps the endpoint cheap. */
const LINK_LIMIT = { rateLimit: { max: 10, timeWindow: "1 minute" } };

@Controller({ path: "auth", version: "1" })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Post("sign-up")
  @RouteConfig(SIGN_UP_LIMIT)
  async signUp(
    @Body(new ZodValidationPipe(signUpSchema)) body: SignUpInput,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ user: SessionUser }> {
    return this.respond(await this.auth.signUp(body, clientInfo(request)), reply);
  }

  @Post("sign-in")
  @HttpCode(200)
  @RouteConfig(SIGN_IN_LIMIT)
  async signIn(
    @Body(new ZodValidationPipe(signInSchema)) body: SignInInput,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ user: SessionUser }> {
    return this.respond(await this.auth.signIn(body, clientInfo(request)), reply);
  }

  @Post("sign-out")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async signOut(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.auth.signOut(request.sessionToken);
    // Same attributes as when set: a __Host- cookie is only replaced by a Secure one.
    reply.clearCookie(SESSION_COOKIE, {
      httpOnly: true,
      secure: this.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
    });
  }

  @Get("me")
  @UseGuards(SessionGuard)
  me(@Req() request: AuthenticatedRequest): Me {
    return { user: request.user, emailEnabled: this.auth.emailEnabled };
  }

  /** From the link in the verification email. Works without a session: the link may open in another browser. */
  @Post("verify-email")
  @HttpCode(204)
  @RouteConfig(LINK_LIMIT)
  async verifyEmail(@Body(new ZodValidationPipe(emailTokenSchema)) body: EmailTokenInput): Promise<void> {
    await this.auth.verifyEmail(body.token);
  }

  @Post("verify-email/resend")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  @RouteConfig(LINK_LIMIT)
  async resendVerification(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.auth.requestVerification(request.user);
  }

  /** From the link sent when an account gets locked. Ends the lock; the password is still needed. */
  @Post("unlock")
  @HttpCode(204)
  @RouteConfig(LINK_LIMIT)
  async unlock(@Body(new ZodValidationPipe(emailTokenSchema)) body: EmailTokenInput): Promise<void> {
    await this.auth.unlock(body.token);
  }

  private respond(session: IssuedSession, reply: FastifyReply): { user: SessionUser } {
    reply.setCookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      secure: this.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      expires: session.expiresAt,
    });
    return { user: session.user };
  }
}

function clientInfo(request: FastifyRequest): ClientInfo {
  const userAgent = request.headers["user-agent"];
  return { ipAddress: request.ip ?? null, userAgent: userAgent ? userAgent.slice(0, 300) : null };
}
