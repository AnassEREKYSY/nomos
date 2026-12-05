import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { createApp } from "./app.factory.js";
import { ENV } from "./config/config.module.js";
import { type Env } from "./config/env.js";

async function bootstrap(): Promise<void> {
  const app = await createApp();
  const env = app.get<Env>(ENV);
  await app.listen(env.PORT, env.HOST);
  Logger.log(`API listening on ${env.HOST}:${env.PORT}`, "Bootstrap");
}

bootstrap().catch((error: unknown) => {
  Logger.error(error, "Bootstrap");
  process.exit(1);
});
