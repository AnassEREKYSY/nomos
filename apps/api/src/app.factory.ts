import { DatabaseErrorFilter } from "./common/database-error.filter.js";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { HttpException, HttpStatus, Logger, VersioningType } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { AppModule } from "./app.module.js";
import { originCheck } from "./common/origin-check.js";
import { createRedis, redisReady } from "./common/redis.js";
import { type Env, loadEnv } from "./config/env.js";

const ONE_MEGABYTE = 1_048_576;
const LEVELS = ["error", "warn", "log", "debug", "verbose"] as const;

/** A hop count becomes "trust the N closest hops", which is how proxy-addr counts them. */
function toFastifyTrustProxy(
  value: Env["TRUST_PROXY"],
): false | string[] | ((addr: string, hop: number) => boolean) {
  return typeof value === "number" ? (_addr, hop) => hop < value : value;
}

/** LOG_LEVEL=warn enables "error" and "warn"; each level includes the more severe ones. */
function logLevels(level: Env["LOG_LEVEL"]): (typeof LEVELS)[number][] {
  return LEVELS.slice(0, LEVELS.indexOf(level) + 1);
}

/** Builds the configured application. Shared by main.ts and the end-to-end tests. */
export async function createApp(): Promise<NestFastifyApplication> {
  const env: Env = loadEnv();
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot(env),
    new FastifyAdapter({ bodyLimit: ONE_MEGABYTE, trustProxy: toFastifyTrustProxy(env.TRUST_PROXY) }),
    { logger: logLevels(env.LOG_LEVEL) },
  );

  await app.register(helmet, {
    // The API only serves JSON: deny every resource type.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  });
  await app.register(cookie);
  // Limits are opt-in per route (auth routes). Counters live in Redis so they hold across API instances.
  const rateLimitRedis = env.REDIS_URL ? createRedis(env.REDIS_URL) : null;
  if (rateLimitRedis && !(await redisReady(rateLimitRedis, 5_000))) {
    // Production stops instead, like the database role check: the container restarts and tries again.
    if (env.NODE_ENV === "production") {
      rateLimitRedis.disconnect();
      throw new Error("Redis did not answer within 5 s: refusing to start without rate limits");
    }
    Logger.warn("Redis did not answer within 5 s: starting with rate limits off until it does", "Bootstrap");
  }
  await app.register(rateLimit, {
    global: false,
    // If Redis is unreachable, sign-in keeps working: the per-account lockout in Postgres still applies.
    skipOnError: true,
    // Thrown as a Nest HttpException so the global exception layer answers 429, not 500.
    errorResponseBuilder: (_request, context) =>
      new HttpException(
        { statusCode: 429, message: `Too many attempts. Try again in ${context.after}.` },
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    ...(rateLimitRedis ? { redis: rateLimitRedis } : {}),
  });
  app.enableCors({ origin: env.WEB_ORIGIN, credentials: true });
  app.getHttpAdapter().getInstance().addHook("onRequest", originCheck(env.WEB_ORIGIN));
  app.useGlobalFilters(new DatabaseErrorFilter(app.getHttpAdapter()));
  app.setGlobalPrefix("api");
  app.enableVersioning({ type: VersioningType.URI });
  app.enableShutdownHooks();
  if (rateLimitRedis)
    app
      .getHttpAdapter()
      .getInstance()
      .addHook("onClose", async () => rateLimitRedis.disconnect());

  return app;
}
