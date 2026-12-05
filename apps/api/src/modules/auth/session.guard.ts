import { type CanActivate, type ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { type SessionUser } from "@nomos/shared";
import { type FastifyRequest } from "fastify";
import { AuthService } from "./auth.service.js";
import { SESSION_COOKIE } from "./session-token.js";

export type AuthenticatedRequest = FastifyRequest & { user: SessionUser; sessionToken: string };

/** Rejects requests without a valid session and attaches the signed-in user to the request. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest & Partial<AuthenticatedRequest>>();
    const token = request.cookies?.[SESSION_COOKIE];
    const user = token ? await this.auth.resolveSession(token) : null;
    if (!token || !user) throw new UnauthorizedException("Sign in to continue");
    request.user = user;
    request.sessionToken = token;
    return true;
  }
}
