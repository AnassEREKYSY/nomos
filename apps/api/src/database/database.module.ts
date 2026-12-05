import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { ENV } from "../config/config.module.js";
import { type Env } from "../config/env.js";
import { createDatabase, type DatabaseHandle } from "./client.js";

export const DATABASE = Symbol("DATABASE");

/** One connection pool for the whole API, closed on shutdown. The pool connects lazily on first query. */
@Global()
@Module({
  providers: [
    { provide: DATABASE, inject: [ENV], useFactory: (env: Env) => createDatabase(env.DATABASE_URL) },
  ],
  exports: [DATABASE],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly handle: DatabaseHandle) {}

  async onApplicationShutdown(): Promise<void> {
    await this.handle.pool.end();
  }
}
