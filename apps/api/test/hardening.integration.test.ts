import "reflect-metadata";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Cache } from "../src/common/cache.module.js";
import { type Env } from "../src/config/env.js";
import { createDatabase } from "../src/database/client.js";
import { connectedRole, roleProblem } from "../src/database/role-check.js";

/** The client fails fast instead of queueing (src/common/redis.ts), so a test waits for it to be connected. */
async function connected(cache: Cache): Promise<Cache> {
  const client = (cache as unknown as { redis: Redis }).redis;
  if (client.status !== "ready") await new Promise((resolve) => client.once("ready", resolve));
  return cache;
}

const ownerUrl = process.env.DATABASE_MIGRATION_URL as string;
const redisUrl = process.env.REDIS_URL;

describe("database role check on a real server", () => {
  it("flags the owner connection, which skips row-level security", async () => {
    const owner = createDatabase(ownerUrl, { max: 1 });
    try {
      const attributes = await connectedRole(owner.pool);
      expect(attributes.superuser || attributes.bypassRls).toBe(true);
      expect(roleProblem(attributes)).toMatch(/row-level security would not apply/);
    } finally {
      await owner.pool.end();
    }
  });
});

describe.skipIf(!redisUrl)("cache on Redis", () => {
  let cache: Cache;
  const redis = new Redis(redisUrl as string);

  beforeAll(async () => {
    cache = await connected(new Cache({ REDIS_URL: redisUrl } as unknown as Env));
  });
  const run = `hardening-${Date.now()}`;

  afterAll(async () => {
    await cache.onApplicationShutdown();
    await redis.quit();
  });

  it("deletes every key under a prefix, across many SCAN pages, and nothing else", async () => {
    const keys = Array.from({ length: 450 }, (_, i) => `${run}:company:${i}`);
    await redis.mset(...keys.flatMap((key) => [key, "1"]));
    await redis.set(`${run}:other`, "1");
    await redis.set(`${run}:company*star`, "1");
    await cache.delete(`${run}:company:`);
    expect(await redis.exists(...keys)).toBe(0);
    expect(await redis.exists(`${run}:other`, `${run}:company*star`)).toBe(2);
    await redis.del(`${run}:other`, `${run}:company*star`);
  });

  it("treats glob characters in a prefix literally", async () => {
    await redis.set(`${run}:a*:1`, "1");
    await redis.set(`${run}:ab:1`, "1");
    await cache.delete(`${run}:a*:`);
    expect(await redis.exists(`${run}:a*:1`)).toBe(0);
    expect(await redis.exists(`${run}:ab:1`)).toBe(1);
    await redis.del(`${run}:ab:1`);
  });

  it("counts across instances and sets the window once", async () => {
    const key = `${run}:quota`;
    const other = await connected(new Cache({ REDIS_URL: redisUrl } as unknown as Env));
    expect(await cache.count(key, 120)).toBe(1);
    expect(await other.count(key, 120)).toBe(2);
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(100);
    expect(ttl).toBeLessThanOrEqual(120);
    await other.onApplicationShutdown();
    await redis.del(key);
  });
});
