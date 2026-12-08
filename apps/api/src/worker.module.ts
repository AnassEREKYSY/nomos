import { type DynamicModule, Module } from "@nestjs/common";
import { CacheModule } from "./common/cache.module.js";
import { MailModule } from "./common/mail/mail.module.js";
import { ConfigModule } from "./config/config.module.js";
import { type Env } from "./config/env.js";
import { DatabaseModule } from "./database/database.module.js";
import { MaintenanceModule } from "./modules/maintenance/maintenance.module.js";
import { RemindersModule } from "./modules/reminders/reminders.module.js";

/** What the background worker needs: no HTTP, only the database, the cache, the reminders and housekeeping. */
@Module({})
export class WorkerModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        ConfigModule.forRoot(env),
        DatabaseModule,
        CacheModule,
        MailModule,
        RemindersModule,
        MaintenanceModule,
      ],
    };
  }
}
