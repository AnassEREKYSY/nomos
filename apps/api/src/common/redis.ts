import { Logger } from "@nestjs/common";
import { Redis } from "ioredis";

const logger = new Logger("Redis");

/**
 * Redis client tuned to fail fast. Without this, ioredis queues commands while it reconnects and every
 * request that touches Redis waits seconds. Here a command fails within half a second, callers fall back
 * (rate limits skip, the cache reads from Postgres), and connection errors are logged once per outage.
 */
export function createRedis(url: string): Redis {
  const client = new Redis(url, {
    enableOfflineQueue: false,
    connectTimeout: 2_000,
    commandTimeout: 500,
    maxRetriesPerRequest: 1,
    retryStrategy: (attempt) => Math.min(attempt * 500, 5_000),
  });
  let down = false;
  client.on("error", (error: Error) => {
    if (!down) logger.warn(`Unavailable: ${error.message}`);
    down = true;
  });
  client.on("ready", () => {
    if (down) logger.log("Back online");
    down = false;
  });
  return client;
}
