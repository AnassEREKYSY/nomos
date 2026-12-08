import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  type ChangeEmailInput,
  type ChangePasswordInput,
  describeUserAgent,
  type Me,
  type SessionInfo,
  type SessionUser,
} from "@nomos/shared";
import { Cache } from "../../common/cache.module.js";
import {
  emailChangeConfirmation,
  emailChangeNotice,
  passwordChangedNotice,
  passwordResetEmail,
} from "../../common/mail/account-emails.js";
import { MAILER, Mailer } from "../../common/mail/mailer.js";
import { AuthRepository, SESSION_ID_LENGTH } from "./auth.repository.js";
import { AuthService } from "./auth.service.js";
import { dummyPasswordHash, hashPassword, verifyPassword } from "./password.js";
import { hashSessionToken } from "./session-token.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Current-password checks per account per hour: a stolen session can't be used to guess the password. */
export const PASSWORD_CHECKS_PER_HOUR = 10;
/** Reset emails per account per hour, from "Forgot password?". */
export const RESETS_PER_HOUR = 3;

/** The signed-in user's own account: name, email, password, sessions. Plus "Forgot password?". */
@Injectable()
export class ProfileService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly auth: AuthService,
    private readonly cache: Cache,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  async updateName(user: SessionUser, fullName: string): Promise<Me> {
    await this.repository.updateFullName(user.id, fullName);
    return { user: { ...user, fullName }, emailEnabled: this.mailer.ready };
  }

  /**
   * Sends a confirmation link to the new address; the account keeps its current one until that link is used.
   * The current address is told, with a way to change the password.
   */
  async requestEmailChange(user: SessionUser, input: ChangeEmailInput): Promise<void> {
    if (!this.mailer.ready) throw new ServiceUnavailableException("This server can't send email yet");
    await this.checkPassword(user, input.currentPassword);
    if (input.email === user.email) throw new ConflictException("That's already your email");
    if (await this.repository.emailInUse(input.email, user.id)) {
      throw new ConflictException("Another account uses this email");
    }
    const link = await this.auth.recordLink(user.id, "change_email", DAY_MS, undefined, input.email);
    if (!link) return;
    await this.auth.deliverLink(link, (url) => emailChangeConfirmation(url));
    // The current address gets a way back that works before and after the change: "This wasn't me".
    void this.auth
      .recordLink(user.id, "revert_email", 7 * DAY_MS)
      .then(
        (revert) =>
          revert &&
          this.auth.deliverLink(revert, (url) => emailChangeNotice(user.fullName, input.email, url)),
      )
      .catch((error: unknown) => this.auth.backgroundFailed("revert_email", error));
  }

  /** "This wasn't me": the old address back, a new password, everyone signed out, every pending link cancelled. */
  async secureAccount(token: string, newPassword: string): Promise<void> {
    const result = await this.repository.revertEmail(
      hashSessionToken(token),
      await hashPassword(newPassword),
    );
    if (result === null) throw new BadRequestException("This link has expired or was already used");
    if (result === "taken") throw new ConflictException("Another account uses that address now");
  }

  async confirmEmailChange(token: string): Promise<void> {
    const result = await this.repository.applyEmailChange(hashSessionToken(token));
    if (result === null) throw new BadRequestException("This link has expired or was already used");
    if (result === "taken") throw new ConflictException("Another account started using this email meanwhile");
  }

  /** New password: every other session ends, and the owner is told, with a link to take the account back. */
  async changePassword(user: SessionUser, sessionToken: string, input: ChangePasswordInput): Promise<void> {
    await this.checkPassword(user, input.currentPassword);
    await this.repository.updatePassword(user.id, await hashPassword(input.newPassword));
    await this.repository.revokeOtherSessions(user.id, hashSessionToken(sessionToken));
    // A pending email change or reset someone else holds must die with the old password.
    await this.repository.cancelAccountLinks(user.id);
    if (this.mailer.ready) {
      void this.auth
        .recordLink(user.id, "reset", HOUR_MS)
        .then(
          (link) => link && this.auth.deliverLink(link, (url) => passwordChangedNotice(user.fullName, url)),
        )
        .catch((error: unknown) => this.auth.backgroundFailed("reset", error));
    }
  }

  /**
   * "Forgot password?". Answers the same whether the address has an account or not, and sends in the background
   * so the timing doesn't tell either.
   */
  async forgotPassword(email: string): Promise<void> {
    if (!this.mailer.ready) throw new ServiceUnavailableException("This server can't send email yet");
    void this.sendReset(email).catch((error: unknown) => this.auth.backgroundFailed("reset", error));
  }

  /** Sets the new password from a reset link. Every session ends; the address is proven by the link. */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    const userId = await this.repository.useEmailToken("reset", hashSessionToken(token));
    if (!userId) throw new BadRequestException("This link has expired or was already used");
    await this.repository.updatePassword(userId, await hashPassword(newPassword));
    await this.repository.revokeOtherSessions(userId, "");
    await this.repository.cancelAccountLinks(userId);
    await this.repository.markEmailVerified(userId);
  }

  async sessions(user: SessionUser, sessionToken: string): Promise<SessionInfo[]> {
    const current = hashSessionToken(sessionToken);
    const rows = await this.repository.listSessions(user.id);
    return rows.map((row) => ({
      id: row.tokenHash.slice(0, SESSION_ID_LENGTH),
      current: row.tokenHash === current,
      device: describeUserAgent(row.userAgent),
      ipAddress: row.ipAddress,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
    }));
  }

  async signOutSession(user: SessionUser, sessionToken: string, id: string): Promise<void> {
    if (hashSessionToken(sessionToken).startsWith(id)) {
      throw new BadRequestException("That's this browser: use Sign out instead");
    }
    if (!(await this.repository.revokeSessionById(user.id, id)))
      throw new NotFoundException("No such session");
  }

  async signOutOthers(user: SessionUser, sessionToken: string): Promise<void> {
    await this.repository.revokeOtherSessions(user.id, hashSessionToken(sessionToken));
    await this.repository.cancelAccountLinks(user.id);
  }

  private async sendReset(email: string): Promise<void> {
    const facts = await this.repository.findLoginFacts(email);
    if (!facts) return;
    // Counted and recorded under the per-user lock, on its connection: quick repeats can't pass the limit.
    const link = await this.repository.withUserLock(facts.userId, async (tx) => {
      const since = new Date(Date.now() - HOUR_MS);
      if ((await this.repository.emailTokensSince(facts.userId, "reset", since, tx)) >= RESETS_PER_HOUR)
        return null;
      return this.auth.recordLink(facts.userId, "reset", HOUR_MS, tx);
    });
    if (link) await this.auth.deliverLink(link, (url) => passwordResetEmail(link.fullName, url));
  }

  private async checkPassword(user: SessionUser, password: string): Promise<void> {
    const checks = await this.cache.count(`password-check:${user.id}`, 60 * 60);
    if (checks > PASSWORD_CHECKS_PER_HOUR) {
      throw new HttpException("Too many tries. Please wait an hour.", HttpStatus.TOO_MANY_REQUESTS);
    }
    const facts = await this.repository.findLoginFacts(user.email);
    const ok = await verifyPassword(facts?.passwordHash ?? (await dummyPasswordHash()), password);
    if (!facts || !ok) throw new ForbiddenException("Your current password isn't right");
  }
}
