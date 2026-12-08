import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { ENV } from "../config/config.module.js";
import { type Env } from "../config/env.js";
import { createDatabase, type DatabaseHandle } from "./client.js";
import { connectedRole, roleProblem } from "./role-check.js";

export const DATABASE = Symbol("DATABASE");

/** One connection pool for the whole API, closed on shutdown. The pool connects lazily on first query. */
@Global()
@Module({
  providers: [
    { provide: DATABASE, inject: [ENV], useFactory: (env: Env) => createDatabase(env.DATABASE_URL) },
  ],
  exports: [DATABASE],
})
export class DatabaseModule implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(DATABASE) private readonly handle: DatabaseHandle,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Checked at startup, for the API and the worker alike. */
  async onApplicationBootstrap(): Promise<void> {
    if (this.env.NODE_ENV === "test") return;
    const problem = roleProblem(await connectedRole(this.handle.pool));
    if (!problem) return;
    if (this.env.NODE_ENV === "production") throw new Error(problem);
    new Logger("Database").warn(problem);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.handle.pool.end();
  }
}
