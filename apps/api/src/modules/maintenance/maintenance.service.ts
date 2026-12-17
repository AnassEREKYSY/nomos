import { Inject, Injectable, Logger } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { type Redis } from "ioredis";
import { MAILER, type Mailer } from "../../common/mail/mailer.js";
import { ENV } from "../../config/config.module.js";
import { type Env } from "../../config/env.js";
import { type DatabaseHandle } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { REDIS_ALERT_RATIO, redisMemory } from "./redis-memory.js";

const COOLDOWN_KEY = "alert:redis-memory";

/** Housekeeping the worker runs on a schedule. */
@Injectable()
export class MaintenanceService {
  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Checks how full Redis is. Past REDIS_ALERT_RATIO it logs an error and, when OPS_ALERT_EMAIL and email are set
   * up, emails it once every 6 hours at most (the cooldown lives in Redis, so several workers send one email).
   */
  async checkRedisMemory(redis: Redis): Promise<{ ratio: number } | null> {
    const memory = redisMemory(await redis.info("memory"));
    if (!memory || memory.ratio < REDIS_ALERT_RATIO) return memory ? { ratio: memory.ratio } : null;
    const percent = Math.round(memory.ratio * 100);
    const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
    Logger.error(
      `Redis memory at ${percent}% (${mb(memory.usedBytes)} of ${mb(memory.maxBytes)})`,
      "Maintenance",
    );
    if (!this.env.OPS_ALERT_EMAIL || !this.mailer.ready) return { ratio: memory.ratio };
    // The cooldown is claimed before sending, so several workers send one email. A full Redis refuses that write:
    // the alert matters most then, so it goes out anyway. A failed send gives the claim back for the next check.
    let claimed: boolean;
    try {
      claimed = (await redis.set(COOLDOWN_KEY, "1", "EX", 6 * 3600, "NX")) !== null;
    } catch (error) {
      Logger.warn(`Redis alert cooldown not stored: ${(error as Error).message}`, "Maintenance");
      claimed = true;
    }
    if (!claimed) return { ratio: memory.ratio };
    try {
      await this.mailer.send({
        to: this.env.OPS_ALERT_EMAIL,
        fromName: "Nomos",
        replyTo: null,
        subject: `Nomos: Redis memory at ${percent}%`,
        text: [
          `Redis uses ${mb(memory.usedBytes)} of its ${mb(memory.maxBytes)} limit (${percent}%).`,
          "It refuses writes when full: the reminders schedule and the rate limits would stop.",
          "Check the queue (failed and completed jobs kept) and raise maxmemory in docker-compose.prod.yml if needed.",
        ].join("\n\n"),
        html: `<p>Redis uses ${mb(memory.usedBytes)} of its ${mb(memory.maxBytes)} limit (${percent}%).</p><p>It refuses writes when full: the reminders schedule and the rate limits would stop.</p><p>Check the queue and raise <code>maxmemory</code> in docker-compose.prod.yml if needed.</p>`,
        attachments: [],
      });
    } catch (error) {
      await redis.del(COOLDOWN_KEY).catch(() => undefined);
      throw error;
    }
    return { ratio: memory.ratio };
  }

  /** Deletes sessions and email links that ended more than 30 days ago (see purge_expired_auth). */
  async purgeExpiredAuth(): Promise<{ sessionsDeleted: number; tokensDeleted: number }> {
    const result = await this.database.db.execute<{ sessions_deleted: string; tokens_deleted: string }>(
      sql`SELECT * FROM purge_expired_auth()`,
    );
    const row = result.rows[0];
    // MCP connections: expired codes and tokens, and apps that registered but were never approved within a day
    // (registration is open).
    await this.database.db.execute(sql`DELETE FROM oauth_tokens WHERE expires_at < now()`);
    // Disconnected apps stay listed 30 days, with what they did; changes older than 90 days are dropped.
    await this.database.db.execute(
      sql`DELETE FROM oauth_grants WHERE revoked_at < now() - interval '30 days'`,
    );
    await this.database.db.execute(
      sql`DELETE FROM mcp_activity WHERE created_at < now() - interval '90 days'`,
    );
    await this.database.db.execute(
      sql`DELETE FROM oauth_clients c WHERE c.created_at < now() - interval '1 day'
          AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = c.id)`,
    );
    return {
      sessionsDeleted: Number(row?.sessions_deleted ?? 0),
      tokensDeleted: Number(row?.tokens_deleted ?? 0),
    };
  }
}
