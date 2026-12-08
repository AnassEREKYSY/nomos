import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { CompaniesModule } from "../companies/companies.module.js";
import { DocumentsModule } from "../documents/documents.module.js";
import { OverviewController } from "./overview.controller.js";
import { OverviewService } from "./overview.service.js";

@Module({
  imports: [AuthModule, CompaniesModule, DocumentsModule],
  controllers: [OverviewController],
  providers: [OverviewService],
})
export class OverviewModule {}
