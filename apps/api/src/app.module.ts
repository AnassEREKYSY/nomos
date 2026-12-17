import { type DynamicModule, Module } from "@nestjs/common";
import { CacheModule } from "./common/cache.module.js";
import { MailModule } from "./common/mail/mail.module.js";
import { ConfigModule } from "./config/config.module.js";
import { type Env } from "./config/env.js";
import { DatabaseModule } from "./database/database.module.js";
import { HealthModule } from "./health/health.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { ClientsModule } from "./modules/clients/clients.module.js";
import { CompaniesModule } from "./modules/companies/companies.module.js";
import { McpModule } from "./modules/mcp/mcp.module.js";
import { OAuthModule } from "./modules/oauth/oauth.module.js";
import { OverviewModule } from "./modules/overview/overview.module.js";
import { RemindersModule } from "./modules/reminders/reminders.module.js";
import { DocumentsModule } from "./modules/documents/documents.module.js";
import { ProductsModule } from "./modules/products/products.module.js";
import { ReferenceModule } from "./modules/reference/reference.module.js";

@Module({})
export class AppModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(env),
        DatabaseModule,
        CacheModule,
        MailModule,
        HealthModule,
        AuthModule,
        ReferenceModule,
        CompaniesModule,
        ClientsModule,
        ProductsModule,
        DocumentsModule,
        RemindersModule,
        OverviewModule,
        OAuthModule,
        McpModule,
      ],
    };
  }
}
