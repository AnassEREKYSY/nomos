import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { type SessionUser, type SignInInput, type SignUpInput } from "@nomos/shared";
import { unlockEmail, verificationEmail } from "../../common/mail/account-emails.js";
import { MAILER, Mailer } from "../../common/mail/mailer.js";
import { safeErrorText } from "../../common/safe-error.js";
import { ENV } from "../../config/config.module.js";
import { type Transaction } from "../../database/client.js";
import { type Env } from "../../config/env.js";
import { AuthRepository } from "./auth.repository.js";
import { dummyPasswordHash, hashPassword, verifyPassword } from "./password.js";
import { hashSessionToken, newSessionToken } from "./session-token.js";

export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;
const INVALID_CREDENTIALS = "Invalid email or password";
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const UNLOCK_TTL_MS = 60 * 60 * 1000;
/** Verification emails a user can ask for in an hour, the one sent at sign-up included. */
export const VERIFY_EMAILS_PER_HOUR = 3;
const BAD_LINK = "This link has expired or was already used";

export type LinkPurpose = "verify" | "unlock" | "change_email" | "reset" | "revert_email";

/** The page each kind of link opens. */
const LINK_PAGE: Record<LinkPurpose, string> = {
  verify: "verify-email",
  unlock: "unlock",
  change_email: "change-email",
  reset: "reset-password",
  revert_email: "secure-account",
};

export interface PendingLink {
  purpose: LinkPurpose;
  token: string;
  email: string;
  fullName: string;
}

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
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly repository: AuthRepository,
    @Inject(ENV) private readonly env: Env,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  get webOrigin(): string {
    return this.env.WEB_ORIGIN ?? "http://localhost:3000";
  }

  /** Whether this server can send email at all: without it, verifying is impossible and the app says so. */
  get emailEnabled(): boolean {
    return this.mailer.ready;
  }

  async signUp(input: SignUpInput, client: ClientInfo): Promise<IssuedSession> {
    const user = await this.repository.createUser(
      input.email,
      await hashPassword(input.password),
      input.fullName,
    );
    if (!user) throw new ConflictException("An account already exists with this email");
    const session = await this.issueSession(user, client);
    // Not awaited: a slow provider must not hold the sign-up. A failure is logged; the user can ask again.
    if (this.mailer.ready) {
      void this.sendVerification(user.id).catch((error: unknown) => this.backgroundFailed("verify", error));
    }
    return session;
  }

  /** Sends a new verification link, a few times an hour at most. */
  async requestVerification(user: SessionUser): Promise<void> {
    if (user.emailVerified) throw new ConflictException("This email is already confirmed");
    if (!this.mailer.ready) throw new ServiceUnavailableException("This server can't send email yet");
    // Counted and recorded under a per-user lock, so parallel requests can't pass the limit together.
    const link = await this.repository.withUserLock(user.id, async (tx) => {
      const sent = await this.repository.emailTokensSince(
        user.id,
        "verify",
        new Date(Date.now() - 60 * 60 * 1000),
        tx,
      );
      if (sent >= VERIFY_EMAILS_PER_HOUR) {
        throw new HttpException(
          "A few links were sent already: check your inbox, or try again in an hour",
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      return this.recordLink(user.id, "verify", VERIFY_TTL_MS, tx);
    });
    if (link) await this.deliverLink(link, (url) => verificationEmail(url));
  }

  async verifyEmail(token: string): Promise<void> {
    const userId = await this.repository.useEmailToken("verify", hashSessionToken(token));
    if (!userId) throw new BadRequestException(BAD_LINK);
    await this.repository.markEmailVerified(userId);
  }

  /** Ends a lock early, from the link sent when it started. The password is still needed to sign in. */
  async unlock(token: string): Promise<void> {
    const userId = await this.repository.useEmailToken("unlock", hashSessionToken(token));
    if (!userId) throw new BadRequestException(BAD_LINK);
    await this.repository.unlockAccount(userId);
  }

  private async sendVerification(userId: string): Promise<void> {
    const link = await this.recordLink(userId, "verify", VERIFY_TTL_MS);
    if (link) await this.deliverLink(link, (url) => verificationEmail(url));
  }

  private async sendUnlock(userId: string): Promise<void> {
    const link = await this.recordLink(userId, "unlock", UNLOCK_TTL_MS);
    if (link) await this.deliverLink(link, (url) => unlockEmail(link.fullName, url, LOCK_MINUTES));
  }

  /**
   * Stores a new single-use token; the raw token only goes in the email. It is for the account's current address,
   * or for `toEmail` when confirming a new one.
   */
  async recordLink(
    userId: string,
    purpose: LinkPurpose,
    ttlMs: number,
    db?: Transaction,
    toEmail?: string,
  ): Promise<PendingLink | null> {
    const contact = await this.repository.userContact(userId, db);
    if (!contact) return null;
    const token = newSessionToken();
    await this.repository.createEmailToken(
      {
        userId,
        purpose,
        email: toEmail ?? contact.email,
        tokenHash: hashSessionToken(token),
        expiresAt: new Date(Date.now() + ttlMs),
      },
      db,
    );
    return { purpose, token, email: toEmail ?? contact.email, fullName: contact.fullName };
  }

  /**
   * The token goes after "#": browsers never send that part to any server, so it stays out of every access log,
   * the shared reverse proxy's included. The page reads it and posts it.
   */
  async deliverLink(
    link: PendingLink,
    build: (url: string) => { subject: string; text: string; html: string },
  ): Promise<void> {
    const email = build(`${this.webOrigin}/${LINK_PAGE[link.purpose]}#token=${link.token}`);
    try {
      await this.mailer.send({ to: link.email, fromName: "Nomos", replyTo: null, attachments: [], ...email });
    } catch (error) {
      this.logger.warn(`Could not send the ${link.purpose} email: ${safeErrorText(error)}`);
      // The provider is down or refused: a plain answer, not a 500. The link that never left is still counted.
      throw new ServiceUnavailableException(
        "Couldn't send the email right now. Please try again in a few minutes.",
      );
    }
  }

  /** Background sends: delivery failures are logged in deliverLink, this logs what fails before it. */
  backgroundFailed(purpose: LinkPurpose, error: unknown): void {
    if (!(error instanceof ServiceUnavailableException)) {
      this.logger.warn(`Could not prepare the ${purpose} email: ${safeErrorText(error)}`);
    }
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
      if (attempt >= MAX_FAILED_LOGINS) {
        await this.repository.lockAccount(facts.userId, LOCK_MINUTES);
        // The owner gets a way back in. Not awaited, so the answer takes the same time as any other failure.
        if (this.mailer.ready) {
          void this.sendUnlock(facts.userId).catch((error: unknown) =>
            this.backgroundFailed("unlock", error),
          );
        }
      }
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    await this.repository.recordSuccessfulLogin(facts.userId);
    return this.issueSession(
      { id: facts.userId, email: input.email, fullName: "", emailVerified: false },
      client,
      true,
    );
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
