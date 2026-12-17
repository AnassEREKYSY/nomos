import { Inject, Injectable } from "@nestjs/common";
import { type SessionUser } from "@nomos/shared";
import { and, desc, eq, gt, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { pgCode } from "../../common/safe-error.js";
import { type Database, type DatabaseHandle, type Transaction } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { emailTokens, oauthGrants, sessions, users } from "../../database/schema/index.js";

/** Characters of the session hash shown as its public id: enough to never collide in one user's sessions. */
export const SESSION_ID_LENGTH = 16;

export interface LoginFacts {
  userId: string;
  passwordHash: string;
  failedLoginCount: number;
  lockedUntil: Date | null;
}

export interface NewSession {
  tokenHash: string;
  userId: string;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
}

/** All SQL for authentication. Selects explicit columns: the app role cannot read password hashes directly. */
@Injectable()
export class AuthRepository {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  private get db() {
    return this.database.db;
  }

  /** Returns null when the email is already taken (unique violation), without revealing it in timing. */
  async createUser(email: string, passwordHash: string, fullName: string): Promise<SessionUser | null> {
    // An address held for a "This wasn't me" link counts as taken. No race: the hold is written while the owner
    // still has the address, so it exists before the address could ever be free.
    if (await this.addressReserved(email)) return null;
    const rows = await this.db
      .insert(users)
      .values({ email, passwordHash, fullName })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id, email: users.email, fullName: users.fullName });
    const row = rows[0];
    return row ? { ...row, emailVerified: false } : null;
  }

  async findLoginFacts(email: string): Promise<LoginFacts | null> {
    const result = await this.db.execute<{
      user_id: string;
      password_hash: string;
      failed_login_count: number;
      locked_until: Date | null;
    }>(sql`SELECT * FROM auth_login_facts(${email})`);
    const row = result.rows[0];
    if (!row) return null;
    return {
      userId: row.user_id,
      passwordHash: row.password_hash,
      failedLoginCount: Number(row.failed_login_count),
      lockedUntil: row.locked_until ? new Date(row.locked_until) : null,
    };
  }

  /**
   * Claims one sign-in attempt BEFORE the password is checked, in a single statement. The row lock serialises
   * concurrent attempts, so a burst cannot slip past the limit while Argon2 runs. When a previous lock has
   * expired, counting starts again from one. Returns null while the account is locked.
   */
  async claimLoginAttempt(userId: string): Promise<number | null> {
    const result = await this.db.execute<{ attempt: number }>(sql`
      UPDATE users SET
        failed_login_count = CASE WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1
                                  ELSE failed_login_count + 1 END,
        locked_until = CASE WHEN locked_until IS NOT NULL AND locked_until <= now() THEN NULL
                            ELSE locked_until END
      WHERE id = ${userId} AND (locked_until IS NULL OR locked_until <= now())
      RETURNING failed_login_count AS attempt
    `);
    const attempt = result.rows[0]?.attempt;
    return attempt === undefined ? null : Number(attempt);
  }

  async lockAccount(userId: string, lockMinutes: number): Promise<void> {
    await this.db.execute(
      sql`UPDATE users SET locked_until = now() + make_interval(mins => ${lockMinutes}) WHERE id = ${userId}`,
    );
  }

  async recordSuccessfulLogin(userId: string): Promise<void> {
    await this.db
      .update(users)
      .set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() })
      .where(eq(users.id, userId));
  }

  async createSession(session: NewSession): Promise<void> {
    await this.db.insert(sessions).values(session);
  }

  async findActiveSession(tokenHash: string, idleDays: number): Promise<SessionUser | null> {
    const rows = await this.db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.tokenHash, tokenHash),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, sql`now()`),
          // Idle timeout: a session unused for too long ends even before its absolute expiry.
          gt(sessions.lastSeenAt, sql`now() - make_interval(days => ${idleDays})`),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row
      ? { id: row.id, email: row.email, fullName: row.fullName, emailVerified: row.emailVerifiedAt !== null }
      : null;
  }

  async userContact(
    userId: string,
    db: Database | Transaction = this.db,
  ): Promise<{ email: string; fullName: string; emailVerified: boolean } | null> {
    const [row] = await db
      .select({ email: users.email, fullName: users.fullName, emailVerifiedAt: users.emailVerifiedAt })
      .from(users)
      .where(eq(users.id, userId));
    return row
      ? { email: row.email, fullName: row.fullName, emailVerified: row.emailVerifiedAt !== null }
      : null;
  }

  async createEmailToken(
    token: {
      userId: string;
      purpose: "verify" | "unlock" | "change_email" | "reset" | "revert_email";
      email: string;
      tokenHash: string;
      expiresAt: Date;
    },
    db: Database | Transaction = this.db,
  ): Promise<void> {
    await db.insert(emailTokens).values(token);
  }

  async emailTokensSince(
    userId: string,
    purpose: "verify" | "unlock" | "change_email" | "reset" | "revert_email",
    since: Date,
    db: Database | Transaction = this.db,
  ): Promise<number> {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(emailTokens)
      .where(
        and(
          eq(emailTokens.userId, userId),
          eq(emailTokens.purpose, purpose),
          gte(emailTokens.createdAt, since),
        ),
      );
    return row?.count ?? 0;
  }

  /**
   * Uses a token once, in one statement: two clicks at the same moment can't both succeed. The account must still
   * have the address the link was sent to.
   */
  async useEmailToken(purpose: "verify" | "unlock" | "reset", tokenHash: string): Promise<string | null> {
    const rows = await this.db
      .update(emailTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(emailTokens.tokenHash, tokenHash),
          eq(emailTokens.purpose, purpose),
          isNull(emailTokens.usedAt),
          gt(emailTokens.expiresAt, sql`now()`),
          sql`${emailTokens.email} = (SELECT ${users.email} FROM ${users} WHERE ${users.id} = ${emailTokens.userId})`,
        ),
      )
      .returning({ userId: emailTokens.userId });
    return rows[0]?.userId ?? null;
  }

  /**
   * Moves the account to the address a change link was sent to, and marks it confirmed: clicking the link proves
   * it. The token is spent in the same transaction, so a refused change (the address was taken since) can be
   * retried. Returns "taken" when another account has that address, null when the link isn't valid.
   */
  async applyEmailChange(tokenHash: string): Promise<{ userId: string; email: string } | "taken" | null> {
    try {
      return await this.db.transaction(async (tx) => {
        const [token] = await tx
          .update(emailTokens)
          .set({ usedAt: new Date() })
          .where(
            and(
              eq(emailTokens.tokenHash, tokenHash),
              eq(emailTokens.purpose, "change_email"),
              isNull(emailTokens.usedAt),
              gt(emailTokens.expiresAt, sql`now()`),
            ),
          )
          .returning({ userId: emailTokens.userId, email: emailTokens.email });
        if (!token) return null;
        if (await this.addressReserved(token.email, token.userId, tx)) throw new AddressReserved();
        await tx
          .update(users)
          .set({ email: token.email, emailVerifiedAt: sql`now()` })
          .where(eq(users.id, token.userId));
        return token;
      });
    } catch (error) {
      if (pgCode(error) === "23505" || error instanceof AddressReserved) return "taken";
      throw error;
    }
  }

  /**
   * Cancels every link that could still move the account or set its password: after a password change, a reset
   * or "sign out everywhere else", a link someone else already holds must stop working.
   */
  async cancelAccountLinks(userId: string, db: Database | Transaction = this.db): Promise<void> {
    await db
      .update(emailTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(emailTokens.userId, userId),
          isNull(emailTokens.usedAt),
          // Not "revert_email": that link belongs to the old address, and whoever holds the account now must not
          // be able to cancel it. It stops working only when used or expired.
          inArray(emailTokens.purpose, ["change_email", "reset"]),
        ),
      );
  }

  /**
   * "This wasn't me": puts back the address the link was sent to, sets the new password, signs out every session
   * and cancels every other pending link, in one transaction. "taken" when another account has the address now.
   */
  async revertEmail(tokenHash: string, passwordHash: string): Promise<string | "taken" | null> {
    try {
      return await this.db.transaction(async (tx) => {
        const [token] = await tx
          .update(emailTokens)
          .set({ usedAt: new Date() })
          .where(
            and(
              eq(emailTokens.tokenHash, tokenHash),
              eq(emailTokens.purpose, "revert_email"),
              isNull(emailTokens.usedAt),
              gt(emailTokens.expiresAt, sql`now()`),
            ),
          )
          .returning({ userId: emailTokens.userId, email: emailTokens.email });
        if (!token) return null;
        await tx
          .update(users)
          .set({
            email: token.email,
            emailVerifiedAt: sql`now()`,
            passwordHash,
            failedLoginCount: 0,
            lockedUntil: null,
          })
          .where(eq(users.id, token.userId));
        // The account is being taken back: every browser and every connected app the other person added ends.
        await this.endAccess(tx, token.userId);
        await this.cancelAccountLinks(token.userId, tx);
        // After two moves (a → b → c) the second way back went to b, which may be the attacker's own address.
        // Only links issued after this one die: an earlier link always went to an earlier holder of the account,
        // so the owner's way back survives an attacker using theirs first. Compared in SQL to keep microseconds.
        await tx
          .update(emailTokens)
          .set({ usedAt: new Date() })
          .where(
            and(
              eq(emailTokens.userId, token.userId),
              eq(emailTokens.purpose, "revert_email"),
              isNull(emailTokens.usedAt),
              gt(
                emailTokens.createdAt,
                sql`(SELECT created_at FROM email_tokens WHERE token_hash = ${tokenHash})`,
              ),
            ),
          );
        return token.userId;
      });
    } catch (error) {
      if (pgCode(error) === "23505") return "taken";
      throw error;
    }
  }

  /** Taken by an account, or held for another account's "This wasn't me" link. */
  async emailInUse(email: string, forUserId?: string): Promise<boolean> {
    const [row] = await this.db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    return Boolean(row) || (await this.addressReserved(email, forUserId));
  }

  /**
   * While a "This wasn't me" link is unused and unexpired, the address it was sent to stays reserved for that
   * account: otherwise whoever moved the account could sign up with the old address and make the way back fail.
   */
  async addressReserved(
    email: string,
    exceptUserId?: string,
    db: Database | Transaction = this.db,
  ): Promise<boolean> {
    const [row] = await db
      .select({ id: emailTokens.userId })
      .from(emailTokens)
      .where(
        and(
          eq(emailTokens.email, email),
          eq(emailTokens.purpose, "revert_email"),
          isNull(emailTokens.usedAt),
          gt(emailTokens.expiresAt, sql`now()`),
          exceptUserId ? ne(emailTokens.userId, exceptUserId) : undefined,
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  async updateFullName(userId: string, fullName: string): Promise<void> {
    await this.db.update(users).set({ fullName }).where(eq(users.id, userId));
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.db
      .update(users)
      .set({ passwordHash, failedLoginCount: 0, lockedUntil: null })
      .where(eq(users.id, userId));
  }

  /** Active sessions of one user, newest use first. The public id is a prefix of the hash, never the token. */
  async listSessions(userId: string) {
    return this.db
      .select({
        tokenHash: sessions.tokenHash,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        ipAddress: sessions.ipAddress,
        userAgent: sessions.userAgent,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, sql`now()`)))
      .orderBy(desc(sessions.lastSeenAt));
  }

  /** Ends one of the user's own sessions by its public id. Returns false when there was none to end. */
  async revokeSessionById(userId: string, publicId: string): Promise<boolean> {
    const rows = await this.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          sql`left(${sessions.tokenHash}, ${SESSION_ID_LENGTH}) = ${publicId}`,
        ),
      )
      .returning({ tokenHash: sessions.tokenHash });
    return rows.length > 0;
  }

  /**
   * Ends every way into the account but one browser: the other sessions and every connected app (MCP). A password
   * change, a reset, "sign out everywhere else" and "This wasn't me" all go through endAccess, so no recovery path
   * can forget the apps.
   */
  async revokeOtherSessions(userId: string, keepTokenHash: string): Promise<void> {
    await this.db.transaction((tx) => this.endAccess(tx, userId, keepTokenHash));
  }

  private async endAccess(tx: Transaction, userId: string, keepTokenHash = ""): Promise<void> {
    const now = new Date();
    await tx
      .update(sessions)
      .set({ revokedAt: now })
      .where(
        and(eq(sessions.userId, userId), isNull(sessions.revokedAt), ne(sessions.tokenHash, keepTokenHash)),
      );
    await tx
      .update(oauthGrants)
      .set({ revokedAt: now })
      .where(and(eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)));
  }

  /** Serialises verification requests of one user until the transaction ends, so the hourly limit is exact. */
  async withUserLock<T>(userId: string, work: (tx: Transaction) => Promise<T>): Promise<T> {
    // Everything inside runs on this one connection: borrowing more while holding the lock could exhaust the
    // pool under parallel requests and stall every other request.
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`verify:${userId}`}, 0))`);
      return work(tx);
    });
  }

  async markEmailVerified(userId: string): Promise<void> {
    await this.db
      .update(users)
      .set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
      .where(eq(users.id, userId));
  }

  async unlockAccount(userId: string): Promise<void> {
    await this.db.update(users).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(users.id, userId));
  }

  /**
   * Marks the session as used, at most every 5 minutes. The idle timeout counts in days, so this costs no
   * precision, and it keeps every request of a busy session from queueing on the same row's lock.
   */
  async touchSession(tokenHash: string): Promise<void> {
    await this.db
      .update(sessions)
      .set({ lastSeenAt: new Date() })
      .where(
        and(eq(sessions.tokenHash, tokenHash), lt(sessions.lastSeenAt, sql`now() - interval '5 minutes'`)),
      );
  }

  async revokeSession(tokenHash: string): Promise<void> {
    await this.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.tokenHash, tokenHash));
  }
}

/** Thrown inside a transaction so the spent link rolls back with it. */
class AddressReserved extends Error {}
