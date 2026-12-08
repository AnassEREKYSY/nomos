import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { loadEnv } from "./config/env.js";
import { MaintenanceService } from "./modules/maintenance/maintenance.service.js";
import { RemindersService } from "./modules/reminders/reminders.service.js";
import { WorkerModule } from "./worker.module.js";

export const QUEUE = "reminders";

/**
 * The background worker: a separate process from the API. BullMQ, on the Redis the API already uses, runs the
 * reminder scan on a schedule; a job scheduler with a fixed id means one schedule however many workers start.
 * The scan itself is safe to run twice at once (reminders are claimed in the database), so Redis only decides
 * when, never whether an email may go out.
 */
async function bootstrap(): Promise<void> {
  const env = loadEnv();
  if (!env.REDIS_URL) throw new Error("The worker needs REDIS_URL");
  const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(env), {
    logger: ["error", "warn", "log"],
  });
  const reminders = app.get(RemindersService);
  const maintenance = app.get(MaintenanceService);
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

  const queue = new Queue(QUEUE, { connection });
  await queue.upsertJobScheduler(
    "reminder-scan",
    { pattern: env.REMINDER_SCAN_CRON, tz: "UTC" },
    { name: "scan", opts: { removeOnComplete: 100, removeOnFail: 500 } },
  );
  // Once a day, at a quiet hour: sessions and email links that ended more than 30 days ago.
  await queue.upsertJobScheduler(
    "auth-purge",
    { pattern: "17 3 * * *", tz: "UTC" },
    { name: "purge", opts: { removeOnComplete: 30, removeOnFail: 100 } },
  );

  const worker = new Worker(
    QUEUE,
    async (job) => {
      if (job.name === "purge") {
        const purged = await maintenance.purgeExpiredAuth();
        Logger.log(`Auth purge: ${JSON.stringify(purged)}`, "Worker");
        return purged;
      }
      if (job.name !== "scan") return null;
      const result = await reminders.scan(new Date());
      Logger.log(`Reminder scan: ${JSON.stringify(result)}`, "Worker");
      return result;
    },
    { connection, concurrency: 1 },
  );
  // Every 10 minutes: how full Redis is. A plain timer, not a BullMQ job: a full Redis refuses the writes BullMQ
  // needs to run its schedule, which is exactly when this check must still run.
  const memoryCheck = setInterval(() => {
    maintenance
      .checkRedisMemory(connection)
      .catch((error: unknown) => Logger.error(`Redis memory check failed: ${String(error)}`, "Worker"));
  }, 10 * 60_000);
  worker.on("failed", (job, error) => Logger.error(`Job ${job?.id} failed: ${error.message}`, "Worker"));
  Logger.log(`Worker started, reminder scan on "${env.REMINDER_SCAN_CRON}" (UTC)`, "Worker");

  const stop = async (signal: string) => {
    Logger.log(`${signal}: finishing the current job, then stopping`, "Worker");
    clearInterval(memoryCheck);
    await worker.close();
    await queue.close();
    await connection.quit();
    await app.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => void stop("SIGTERM"));
  process.once("SIGINT", () => void stop("SIGINT"));
}

bootstrap().catch((error: unknown) => {
  Logger.error(error, "Worker");
  process.exit(1);
});
