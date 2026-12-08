import { Logger, Module } from "@nestjs/common";
import { ENV } from "../../config/config.module.js";
import { type Env } from "../../config/env.js";
import { AuthModule } from "../auth/auth.module.js";
import { CompaniesModule } from "../companies/companies.module.js";
import { DocumentsModule } from "../documents/documents.module.js";
import { MAILER, NoMailer, SmtpMailer } from "./mailer.js";
import { RemindersController } from "./reminders.controller.js";
import { RemindersRepository } from "./reminders.repository.js";
import { RemindersService } from "./reminders.service.js";

@Module({
  imports: [AuthModule, CompaniesModule, DocumentsModule],
  controllers: [RemindersController],
  providers: [
    RemindersRepository,
    RemindersService,
    {
      provide: MAILER,
      inject: [ENV],
      useFactory: (env: Env) => {
        if (env.SMTP_URL && env.MAIL_FROM) return new SmtpMailer(env.SMTP_URL, env.MAIL_FROM);
        Logger.warn("SMTP_URL is not set: reminders are recorded as not sent", "Reminders");
        return new NoMailer();
      },
    },
  ],
  exports: [RemindersService],
})
export class RemindersModule {}
