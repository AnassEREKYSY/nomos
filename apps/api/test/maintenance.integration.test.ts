import "reflect-metadata";
import { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";
import { Mailer, type OutgoingEmail } from "../src/common/mail/mailer.js";
import { type Env } from "../src/config/env.js";
import { type DatabaseHandle } from "../src/database/client.js";
import { MaintenanceService } from "../src/modules/maintenance/maintenance.service.js";

const redisUrl = process.env.REDIS_URL;

class RecordingMailer extends Mailer {
  readonly ready = true;
  readonly sent: OutgoingEmail[] = [];
  send(email: OutgoingEmail): Promise<void> {
    this.sent.push(email);
    return Promise.resolve();
  }
}

describe.skipIf(!redisUrl)("Redis memory alert (integration)", () => {
  const redis = new Redis(redisUrl as string);

  afterAll(async () => {
    await redis.config("SET", "maxmemory", "0");
    await redis.del("alert:redis-memory");
    await redis.quit();
  });

  it("alerts once past 80 % of maxmemory, then waits 6 hours before emailing again", async () => {
    await redis.del("alert:redis-memory");
    const mailer = new RecordingMailer();
    const service = new MaintenanceService({} as DatabaseHandle, mailer, {
      OPS_ALERT_EMAIL: "ops@example.com",
    } as unknown as Env);

    await redis.config("SET", "maxmemory", "0");
    expect(await service.checkRedisMemory(redis)).toBeNull();

    const used = Number(/^used_memory:(\d+)/m.exec(await redis.info("memory"))?.[1]);
    await redis.config("SET", "maxmemory", String(Math.ceil(used * 1.1)));
    const first = await service.checkRedisMemory(redis);
    expect(first?.ratio).toBeGreaterThan(0.8);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: "ops@example.com" });
    expect(mailer.sent[0]?.subject).toMatch(/^Nomos: Redis memory at \d+%$/);

    await service.checkRedisMemory(redis);
    expect(mailer.sent).toHaveLength(1);
    expect(await redis.ttl("alert:redis-memory")).toBeGreaterThan(6 * 3600 - 60);
  });

  it("gives the cooldown back when the email fails, so the next check tries again", async () => {
    await redis.del("alert:redis-memory");
    class FailingMailer extends RecordingMailer {
      override send(): Promise<void> {
        return Promise.reject(new Error("provider down"));
      }
    }
    const service = new MaintenanceService({} as DatabaseHandle, new FailingMailer(), {
      OPS_ALERT_EMAIL: "ops@example.com",
    } as unknown as Env);
    const used = Number(/^used_memory:(\d+)/m.exec(await redis.info("memory"))?.[1]);
    await redis.config("SET", "maxmemory", String(Math.ceil(used * 1.1)));
    await expect(service.checkRedisMemory(redis)).rejects.toThrow("provider down");
    expect(await redis.exists("alert:redis-memory")).toBe(0);
  });
});
