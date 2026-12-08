import { Global, Logger, Module } from "@nestjs/common";
import { ENV } from "../../config/config.module.js";
import { type Env } from "../../config/env.js";
import { MAILER, NoMailer, SmtpMailer } from "./mailer.js";

/**
 * One mailer for the whole process: account emails (verification, unlock) in the API, reminders in the worker.
 * Without SMTP_URL nothing is sent, and every caller says so instead of pretending.
 */
@Global()
@Module({
  providers: [
    {
      provide: MAILER,
      inject: [ENV],
      useFactory: (env: Env) => {
        if (env.SMTP_URL && env.MAIL_FROM) return new SmtpMailer(env.SMTP_URL, env.MAIL_FROM);
        Logger.warn("SMTP_URL is not set: no email is sent (verification, unlock, reminders)", "Mail");
        return new NoMailer();
      },
    },
  ],
  exports: [MAILER],
})
export class MailModule {}
