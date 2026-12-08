import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { ReferenceModule } from "../reference/reference.module.js";
import { RulesModule } from "../rules/rules.module.js";
import { CompaniesController } from "./companies.controller.js";
import { CompaniesRepository } from "./companies.repository.js";
import { CompaniesService } from "./companies.service.js";
import { CompanyGuard } from "./company.guard.js";
import { StructureController } from "./structure.controller.js";
import { StructureService } from "./structure.service.js";

@Module({
  imports: [AuthModule, ReferenceModule, RulesModule],
  controllers: [CompaniesController, StructureController],
  providers: [CompaniesRepository, CompaniesService, CompanyGuard, StructureService],
  exports: [CompaniesRepository, CompanyGuard],
})
export class CompaniesModule {}
