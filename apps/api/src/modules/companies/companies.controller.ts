import { Body, Controller, ForbiddenException, Get, Param, Post, Put, Req, UseGuards } from "@nestjs/common";
import {
  type CompanyProfile,
  type CompanyProfileInput,
  type CompanySummary,
  type CreateCompanyInput,
  type ResolvedRules,
  companyProfileSchema,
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

  /** The company's details and what is still missing before documents can be issued. */
  @Get(":companyId/profile")
  @UseGuards(CompanyGuard)
  profile(@Req() request: CompanyRequest, @Param("companyId") _companyId: string): Promise<CompanyProfile> {
    return this.companies.profile(request.user.id, request.companyId);
  }

  @Put(":companyId/profile")
  @UseGuards(CompanyGuard)
  updateProfile(
    @Req() request: CompanyRequest,
    @Param("companyId") _companyId: string,
    @Body(new ZodValidationPipe(companyProfileSchema)) body: CompanyProfileInput,
  ): Promise<CompanyProfile> {
    // The legal identity printed on every document: owners and admins only.
    if (request.companyRole === "member")
      throw new ForbiddenException("Only an owner or an admin can change this");
    return this.companies.updateProfile(request.user.id, request.companyId, body);
  }
}
