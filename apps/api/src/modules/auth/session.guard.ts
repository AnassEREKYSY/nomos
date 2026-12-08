import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { type SessionUser } from "@nomos/shared";
import { type FastifyRequest } from "fastify";
import { Cache } from "../../common/cache.module.js";
import { AuthService } from "./auth.service.js";
import { SESSION_COOKIE, hashSessionToken } from "./session-token.js";

/**
 * Changes one session can make in ten minutes. Autosave and a busy afternoon stay far below; a script replaying a
 * stolen cookie, or a stuck client looping on a save, stops here instead of filling the database.
 */
export const WRITES_PER_WINDOW = 600;
const WRITE_WINDOW_SECONDS = 600;
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** Ending sessions is never refused, however busy the session was. */
const NEVER_LIMITED = /^\/api\/v1\/auth\/(sign-out|sessions\/sign-out-others|sessions\/[^/]+)$/;

export type AuthenticatedRequest = FastifyRequest & { user: SessionUser; sessionToken: string };

/** Rejects requests without a valid session and attaches the signed-in user to the request. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly cache: Cache,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest & Partial<AuthenticatedRequest>>();
    const token = request.cookies?.[SESSION_COOKIE];
    const user = token ? await this.auth.resolveSession(token) : null;
    if (!token || !user) throw new UnauthorizedException("Sign in to continue");
    request.user = user;
    request.sessionToken = token;
    if (WRITES.has(request.method) && !NEVER_LIMITED.test(request.url.split("?")[0] ?? "")) {
      // Keyed on part of the token's hash: Redis never holds anything that could be replayed as a session.
      const key = `writes:${hashSessionToken(token).slice(0, 24)}`;
      if ((await this.cache.count(key, WRITE_WINDOW_SECONDS)) > WRITES_PER_WINDOW) {
        throw new HttpException(
          { statusCode: 429, message: "Too many changes in a short time. Wait a few minutes and try again." },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    return true;
  }
}
