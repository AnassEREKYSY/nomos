import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from "@nestjs/common";
import { Redis } from "ioredis";
import { ENV } from "../config/config.module.js";
import { type Env } from "../config/env.js";

/**
 * Small JSON cache. Redis when REDIS_URL is set (shared by every API instance), otherwise an in-process map
 * for development and tests. A cache failure never fails a request: it falls back to the source of truth.
 */
@Injectable()
export class Cache implements OnApplicationShutdown {
  private readonly redis: Redis | null;
  private readonly local = new Map<string, { value: string; expiresAt: number }>();

  constructor(@Inject(ENV) env: Env) {
    this.redis = env.REDIS_URL
      ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true })
      : null;
  }

  async getOrSet<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
    const hit = await this.read(key);
    if (hit !== null) return JSON.parse(hit) as T;
    const value = await load();
    await this.write(key, JSON.stringify(value), ttlSeconds);
    return value;
  }

  async delete(prefix: string): Promise<void> {
    for (const key of this.local.keys()) if (key.startsWith(prefix)) this.local.delete(key);
    if (!this.redis) return;
    try {
      const keys = await this.redis.keys(`${prefix}*`);
      if (keys.length) await this.redis.del(...keys);
    } catch {
      // Entries expire on their own.
    }
  }

  private async read(key: string): Promise<string | null> {
    if (this.redis) {
      try {
        return await this.redis.get(key);
      } catch {
        return null;
      }
    }
    const entry = this.local.get(key);
    if (!entry || entry.expiresAt < Date.now()) return null;
    return entry.value;
  }

  private async write(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.set(key, value, "EX", ttlSeconds);
      } catch {
        // Serving without cache is fine.
      }
      return;
    }
    this.local.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async onApplicationShutdown(): Promise<void> {
    this.redis?.disconnect();
  }
}

@Global()
@Module({ providers: [Cache], exports: [Cache] })
export class CacheModule {}
