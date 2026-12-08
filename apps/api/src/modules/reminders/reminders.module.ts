import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { CompaniesModule } from "../companies/companies.module.js";
import { DocumentsModule } from "../documents/documents.module.js";
import { RemindersController } from "./reminders.controller.js";
import { RemindersRepository } from "./reminders.repository.js";
import { RemindersService } from "./reminders.service.js";

@Module({
  imports: [AuthModule, CompaniesModule, DocumentsModule],
  controllers: [RemindersController],
  providers: [RemindersRepository, RemindersService],
  exports: [RemindersService],
})
export class RemindersModule {}
