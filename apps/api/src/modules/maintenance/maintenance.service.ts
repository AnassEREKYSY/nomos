import { Inject, Injectable, Logger } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { type Redis } from "ioredis";
import { MAILER, type Mailer } from "../../common/mail/mailer.js";
import { ENV } from "../../config/config.module.js";
import { type Env } from "../../config/env.js";
import { type DatabaseHandle } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { REDIS_ALERT_RATIO, redisMemory } from "./redis-memory.js";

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
    const first = await redis.set("alert:redis-memory", "1", "EX", 6 * 3600, "NX");
    if (first && this.env.OPS_ALERT_EMAIL && this.mailer.ready) {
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
    }
    return { ratio: memory.ratio };
  }

  /** Deletes sessions and email links that ended more than 30 days ago (see purge_expired_auth). */
  async purgeExpiredAuth(): Promise<{ sessionsDeleted: number; tokensDeleted: number }> {
    const result = await this.database.db.execute<{ sessions_deleted: string; tokens_deleted: string }>(
      sql`SELECT * FROM purge_expired_auth()`,
    );
    const row = result.rows[0];
    return {
      sessionsDeleted: Number(row?.sessions_deleted ?? 0),
      tokensDeleted: Number(row?.tokens_deleted ?? 0),
    };
  }
}
