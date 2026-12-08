import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import { type Reminder, type ReminderSettings, reminderSettingsSchema } from "@nomos/shared";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { SessionGuard } from "../auth/session.guard.js";
import { CompanyGuard, type CompanyRequest } from "../companies/company.guard.js";
import { RemindersService } from "./reminders.service.js";

const scopeOf = (request: CompanyRequest) => ({ companyId: request.companyId, userId: request.user.id });

/** Reminder settings for a company, and the reminders of one invoice. */
@Controller({ path: "companies/:companyId", version: "1" })
@UseGuards(SessionGuard, CompanyGuard)
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get("reminder-settings")
  settings(@Req() request: CompanyRequest) {
    return this.reminders.settings(scopeOf(request));
  }

  /** Turning reminders on sends emails to clients in the company's name: owners and admins only. */
  @Put("reminder-settings")
  save(
    @Req() request: CompanyRequest,
    @Body(new ZodValidationPipe(reminderSettingsSchema)) body: ReminderSettings,
  ) {
    if (request.companyRole === "member")
      throw new ForbiddenException("Only an owner or an admin can change this");
    return this.reminders.saveSettings(scopeOf(request), body);
  }

  @Get("invoices/:invoiceId/reminders")
  history(
    @Req() request: CompanyRequest,
    @Param("invoiceId", ParseUUIDPipe) id: string,
  ): Promise<Reminder[]> {
    return this.reminders.history(scopeOf(request), id);
  }

  @Post("invoices/:invoiceId/reminders")
  send(@Req() request: CompanyRequest, @Param("invoiceId", ParseUUIDPipe) id: string): Promise<Reminder> {
    return this.reminders.sendNow(scopeOf(request), id);
  }
}
