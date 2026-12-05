import helmet from "@fastify/helmet";
import { VersioningType } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { AppModule } from "./app.module.js";
import { ENV } from "./config/config.module.js";
import { type Env } from "./config/env.js";

const ONE_MEGABYTE = 1_048_576;

/** Builds the configured application. Shared by main.ts and the end-to-end tests. */
export async function createApp(): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: ONE_MEGABYTE, trustProxy: true }),
    { bufferLogs: true },
  );
  const env = app.get<Env>(ENV);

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
