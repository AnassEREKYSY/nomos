import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  type CompanyStructure,
  type ScheduleLegalFormInput,
  type ScheduleVatInput,
  scheduleLegalFormSchema,
  scheduleVatSchema,
  setActivitySchema,
  setVatOnDebitsSchema,
} from "@nomos/shared";
import { type z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { SessionGuard } from "../auth/session.guard.js";
import { CompanyGuard, type CompanyRequest } from "./company.guard.js";
import { StructureService } from "./structure.service.js";

/** The company's structure: its activity, VAT status and legal form, and changes scheduled on them. */
@Controller({ path: "companies/:companyId/structure", version: "1" })
@UseGuards(SessionGuard, CompanyGuard)
export class StructureController {
  constructor(private readonly structure: StructureService) {}

  @Get()
  get(@Req() request: CompanyRequest, @Param("companyId") _companyId: string): Promise<CompanyStructure> {
    return this.structure.get(request.user.id, request.companyId);
  }

  @Put("activity")
  @HttpCode(204)
  async activity(
    @Req() request: CompanyRequest,
    @Param("companyId") _companyId: string,
    @Body(new ZodValidationPipe(setActivitySchema)) body: z.infer<typeof setActivitySchema>,
  ): Promise<void> {
    ownerOrAdmin(request);
    await this.structure.setActivity(request.user.id, request.companyId, body.activity);
  }

  @Put("vat-on-debits")
  @HttpCode(204)
  async vatOnDebits(
    @Req() request: CompanyRequest,
    @Param("companyId") _companyId: string,
    @Body(new ZodValidationPipe(setVatOnDebitsSchema)) body: z.infer<typeof setVatOnDebitsSchema>,
  ): Promise<void> {
    ownerOrAdmin(request);
    await this.structure.setVatOnDebits(request.user.id, request.companyId, body.enabled);
  }

  @Post("vat")
  @HttpCode(204)
  async vat(
    @Req() request: CompanyRequest,
    @Param("companyId") _companyId: string,
    @Body(new ZodValidationPipe(scheduleVatSchema)) body: ScheduleVatInput,
  ): Promise<void> {
    ownerOrAdmin(request);
    await this.structure.scheduleVat(request.user.id, request.companyId, body);
  }

  @Delete("vat")
  @HttpCode(204)
  async cancelVat(@Req() request: CompanyRequest, @Param("companyId") _companyId: string): Promise<void> {
    ownerOrAdmin(request);
    await this.structure.cancelVat(request.user.id, request.companyId);
  }

  @Post("legal-form")
  @HttpCode(204)
  async legalForm(
    @Req() request: CompanyRequest,
    @Param("companyId") _companyId: string,
    @Body(new ZodValidationPipe(scheduleLegalFormSchema)) body: ScheduleLegalFormInput,
  ): Promise<void> {
    ownerOrAdmin(request);
    await this.structure.scheduleLegalForm(request.user.id, request.companyId, body);
  }

  @Delete("legal-form")
  @HttpCode(204)
  async cancelLegalForm(
    @Req() request: CompanyRequest,
    @Param("companyId") _companyId: string,
  ): Promise<void> {
    ownerOrAdmin(request);
    await this.structure.cancelLegalForm(request.user.id, request.companyId);
  }
}

/** What is printed on every document and how VAT is charged: owners and admins only. */
function ownerOrAdmin(request: CompanyRequest): void {
  if (request.companyRole === "member")
    throw new ForbiddenException("Only an owner or an admin can change this");
}
