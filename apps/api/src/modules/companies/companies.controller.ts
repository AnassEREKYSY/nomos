import { Body, Controller, Get, Param, Post, Req, UseGuards } from "@nestjs/common";
import {
  type CompanySummary,
  type CreateCompanyInput,
  type ResolvedRules,
  createCompanySchema,
} from "@nomos/shared";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { type AuthenticatedRequest, SessionGuard } from "../auth/session.guard.js";
import { CompaniesService, type CreatedCompany } from "./companies.service.js";
import { CompanyGuard, type CompanyRequest } from "./company.guard.js";

@Controller({ path: "companies", version: "1" })
@UseGuards(SessionGuard)
export class CompaniesController {
  constructor(private readonly companies: CompaniesService) {}

  @Post()
  create(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createCompanySchema)) body: CreateCompanyInput,
  ): Promise<CreatedCompany> {
    return this.companies.create(request.user.id, body);
  }

  @Get()
  list(@Req() request: AuthenticatedRequest): Promise<CompanySummary[]> {
    return this.companies.list(request.user.id);
  }

  /** The rules in force today for this company: what the invoice editor applies. */
  @Get(":companyId/rules")
  @UseGuards(CompanyGuard)
  rules(@Req() request: CompanyRequest, @Param("companyId") _companyId: string): Promise<ResolvedRules> {
    return this.companies.rulesFor(request.user.id, request.companyId);
  }
}
