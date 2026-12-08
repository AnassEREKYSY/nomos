import { Inject, Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { type DatabaseHandle } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";

/** Housekeeping the worker runs on a schedule. */
@Injectable()
export class MaintenanceService {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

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
