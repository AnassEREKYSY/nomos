import { Controller, Get, Req, UseGuards } from "@nestjs/common";
import { type Overview } from "@nomos/shared";
import { SessionGuard } from "../auth/session.guard.js";
import { CompanyGuard, type CompanyRequest } from "../companies/company.guard.js";
import { OverviewService } from "./overview.service.js";

@Controller({ path: "companies/:companyId/overview", version: "1" })
@UseGuards(SessionGuard, CompanyGuard)
export class OverviewController {
  constructor(private readonly overview: OverviewService) {}

  @Get()
  get(@Req() request: CompanyRequest): Promise<Overview> {
    return this.overview.get({ companyId: request.companyId, userId: request.user.id });
  }
}
