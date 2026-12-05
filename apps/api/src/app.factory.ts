import helmet from "@fastify/helmet";
import { VersioningType } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { AppModule } from "./app.module.js";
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
  app.enableCors({ origin: env.WEB_ORIGIN, credentials: true });
  app.setGlobalPrefix("api");
  app.enableVersioning({ type: VersioningType.URI });
  app.enableShutdownHooks();

  return app;
}
