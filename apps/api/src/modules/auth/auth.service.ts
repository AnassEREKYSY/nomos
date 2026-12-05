import { ConflictException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { type SessionUser, type SignInInput, type SignUpInput } from "@nomos/shared";
import { ENV } from "../../config/config.module.js";
import { type Env } from "../../config/env.js";
import { AuthRepository } from "./auth.repository.js";
import { dummyPasswordHash, hashPassword, verifyPassword } from "./password.js";
import { hashSessionToken, newSessionToken } from "./session-token.js";

export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;
const INVALID_CREDENTIALS = "Invalid email or password";

export interface ClientInfo {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface IssuedSession {
  user: SessionUser;
  token: string;
  expiresAt: Date;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly repository: AuthRepository,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async signUp(input: SignUpInput, client: ClientInfo): Promise<IssuedSession> {
    const user = await this.repository.createUser(
      input.email,
      await hashPassword(input.password),
      input.fullName,
    );
    if (!user) throw new ConflictException("An account already exists with this email");
    return this.issueSession(user, client);
  }

  async signIn(input: SignInInput, client: ClientInfo): Promise<IssuedSession> {
    const facts = await this.repository.findLoginFacts(input.email);
    const attempt = facts ? await this.repository.claimLoginAttempt(facts.userId) : null;
    if (!facts || attempt === null || attempt > MAX_FAILED_LOGINS) {
      // Unknown email, locked account, or attempts beyond the limit: same work, same answer, same timing.
      await verifyPassword(await dummyPasswordHash(), input.password);
      if (facts && attempt !== null) await this.repository.lockAccount(facts.userId, LOCK_MINUTES);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    if (!(await verifyPassword(facts.passwordHash, input.password))) {
      if (attempt >= MAX_FAILED_LOGINS) await this.repository.lockAccount(facts.userId, LOCK_MINUTES);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    await this.repository.recordSuccessfulLogin(facts.userId);
    return this.issueSession({ id: facts.userId, email: input.email, fullName: "" }, client, true);
  }

  async signOut(token: string): Promise<void> {
    await this.repository.revokeSession(hashSessionToken(token));
  }

  async resolveSession(token: string): Promise<SessionUser | null> {
    const tokenHash = hashSessionToken(token);
    const user = await this.repository.findActiveSession(tokenHash, this.env.SESSION_IDLE_DAYS);
    if (user) await this.repository.touchSession(tokenHash);
    return user;
  }

  private async issueSession(user: SessionUser, client: ClientInfo, reload = false): Promise<IssuedSession> {
    const token = newSessionToken();
    const expiresAt = new Date(Date.now() + this.env.SESSION_TTL_DAYS * 86_400_000);
    await this.repository.createSession({
      tokenHash: hashSessionToken(token),
      userId: user.id,
      expiresAt,
      ...client,
    });
    const fullUser = reload
      ? ((await this.repository.findActiveSession(hashSessionToken(token), this.env.SESSION_IDLE_DAYS)) ??
        user)
      : user;
    return { user: fullUser, token, expiresAt };
  }
}
