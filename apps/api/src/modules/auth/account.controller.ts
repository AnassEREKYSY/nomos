import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import {
  type ChangeEmailInput,
  changeEmailSchema,
  type ChangePasswordInput,
  changePasswordSchema,
  type EmailTokenInput,
  emailTokenSchema,
  type ForgotPasswordInput,
  forgotPasswordSchema,
  type Me,
  type ResetPasswordInput,
  resetPasswordSchema,
  type SessionInfo,
  type UpdateProfileInput,
  updateProfileSchema,
} from "@nomos/shared";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { SESSION_ID_LENGTH } from "./auth.repository.js";
import { ProfileService } from "./profile.service.js";
import { type AuthenticatedRequest, SessionGuard } from "./session.guard.js";

/** Account changes and email links, per IP, on top of the per-account limits in the service. */
const ACCOUNT_LIMIT = { rateLimit: { max: 10, timeWindow: "1 minute" } };
const FORGOT_LIMIT = { rateLimit: { max: 5, timeWindow: "1 minute" } };
/** A session's public id: the first characters of its hash. */
export const SESSION_ID = new RegExp(`^[0-9a-f]{${SESSION_ID_LENGTH}}$`);

/** The signed-in user's own account (the profile page), and the "Forgot password?" flow. */
@Controller({ path: "auth", version: "1" })
export class AccountController {
  constructor(private readonly profile: ProfileService) {}

  @Patch("me")
  @UseGuards(SessionGuard)
  updateName(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(updateProfileSchema)) body: UpdateProfileInput,
  ): Promise<Me> {
    return this.profile.updateName(request.user, body.fullName);
  }

  @Post("me/email")
  @HttpCode(202)
  @UseGuards(SessionGuard)
  @RouteConfig(ACCOUNT_LIMIT)
  async changeEmail(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(changeEmailSchema)) body: ChangeEmailInput,
  ): Promise<void> {
    await this.profile.requestEmailChange(request.user, body);
  }

  /** From the link sent to the new address. Works without a session. */
  @Post("change-email")
  @HttpCode(204)
  @RouteConfig(ACCOUNT_LIMIT)
  async confirmEmailChange(
    @Body(new ZodValidationPipe(emailTokenSchema)) body: EmailTokenInput,
  ): Promise<void> {
    await this.profile.confirmEmailChange(body.token);
  }

  @Post("me/password")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  @RouteConfig(ACCOUNT_LIMIT)
  async changePassword(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(changePasswordSchema)) body: ChangePasswordInput,
  ): Promise<void> {
    await this.profile.changePassword(request.user, request.sessionToken, body);
  }

  @Post("forgot-password")
  @HttpCode(202)
  @RouteConfig(FORGOT_LIMIT)
  async forgotPassword(
    @Body(new ZodValidationPipe(forgotPasswordSchema)) body: ForgotPasswordInput,
  ): Promise<void> {
    await this.profile.forgotPassword(body.email);
  }

  @Post("reset-password")
  @HttpCode(204)
  @RouteConfig(ACCOUNT_LIMIT)
  async resetPassword(
    @Body(new ZodValidationPipe(resetPasswordSchema)) body: ResetPasswordInput,
  ): Promise<void> {
    await this.profile.resetPassword(body.token, body.newPassword);
  }

  /** "This wasn't me", from the notice sent to the old address. Works without a session. */
  @Post("secure-account")
  @HttpCode(204)
  @RouteConfig(ACCOUNT_LIMIT)
  async secureAccount(
    @Body(new ZodValidationPipe(resetPasswordSchema)) body: ResetPasswordInput,
  ): Promise<void> {
    await this.profile.secureAccount(body.token, body.newPassword);
  }

  @Get("sessions")
  @UseGuards(SessionGuard)
  sessions(@Req() request: AuthenticatedRequest): Promise<SessionInfo[]> {
    return this.profile.sessions(request.user, request.sessionToken);
  }

  @Post("sessions/sign-out-others")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async signOutOthers(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.profile.signOutOthers(request.user, request.sessionToken);
  }

  @Delete("sessions/:id")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async signOutSession(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ZodValidationPipe(z.string().regex(SESSION_ID, "Unknown session"))) id: string,
  ): Promise<void> {
    await this.profile.signOutSession(request.user, request.sessionToken, id);
  }
}
