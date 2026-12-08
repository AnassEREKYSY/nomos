import { RouteConfig } from "@nestjs/platform-fastify";
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import {
  type CreditNoteInput,
  type InvoiceListQuery,
  type DocumentSummary,
  type Invoice,
  type InvoiceDraftInput,
  type Page,
  type PaymentData,
  creditNoteSchema,
  invoiceListQuerySchema,
  invoiceDraftSchema,
  paymentInputSchema,
  paymentReversalSchema,
} from "@nomos/shared";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { SessionGuard } from "../auth/session.guard.js";
import { CompanyGuard, type CompanyRequest } from "../companies/company.guard.js";
import { InvoicesService } from "./invoices.service.js";
import { PDF_LIMIT, pdfFile } from "./pdf/pdf-file.js";

const scopeOf = (request: CompanyRequest) => ({ companyId: request.companyId, userId: request.user.id });

/** Invoices and credit notes. A draft is replaced whole (PUT); an issued one only gets a credit note. */
@Controller({ path: "companies/:companyId/invoices", version: "1" })
@UseGuards(SessionGuard, CompanyGuard)
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  list(
    @Req() request: CompanyRequest,
    @Query(new ZodValidationPipe(invoiceListQuerySchema)) query: InvoiceListQuery,
  ): Promise<Page<DocumentSummary>> {
    return this.invoices.list(scopeOf(request), query);
  }

  @Post()
  create(
    @Req() request: CompanyRequest,
    @Body(new ZodValidationPipe(invoiceDraftSchema)) body: InvoiceDraftInput,
  ): Promise<Invoice> {
    return this.invoices.createDraft(scopeOf(request), body);
  }

  @Get(":invoiceId")
  get(@Req() request: CompanyRequest, @Param("invoiceId", ParseUUIDPipe) id: string): Promise<Invoice> {
    return this.invoices.get(scopeOf(request), id);
  }

  @Put(":invoiceId")
  update(
    @Req() request: CompanyRequest,
    @Headers("if-match") ifMatch: string | undefined,
    @Param("invoiceId", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(invoiceDraftSchema)) body: InvoiceDraftInput,
  ): Promise<Invoice> {
    return this.invoices.updateDraft(scopeOf(request), id, body, ifMatch);
  }

  @Delete(":invoiceId")
  @HttpCode(204)
  remove(@Req() request: CompanyRequest, @Param("invoiceId", ParseUUIDPipe) id: string): Promise<void> {
    return this.invoices.deleteDraft(scopeOf(request), id);
  }

  @Post(":invoiceId/issue")
  @HttpCode(200)
  issue(@Req() request: CompanyRequest, @Param("invoiceId", ParseUUIDPipe) id: string): Promise<Invoice> {
    return this.invoices.issue(scopeOf(request), id);
  }

  @Post(":invoiceId/credit-notes")
  creditNote(
    @Req() request: CompanyRequest,
    @Param("invoiceId", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(creditNoteSchema)) body: CreditNoteInput,
  ): Promise<Invoice> {
    return this.invoices.createCreditNote(scopeOf(request), id, body);
  }

  /** The PDF, from the frozen document once issued. A draft gets a watermark. */
  @Post(":invoiceId/payments")
  recordPayment(
    @Req() request: CompanyRequest,
    @Param("invoiceId", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(paymentInputSchema)) body: PaymentData,
  ): Promise<Invoice> {
    return this.invoices.recordPayment(scopeOf(request), id, body);
  }

  @Post(":invoiceId/payments/:paymentId/reversal")
  reversePayment(
    @Req() request: CompanyRequest,
    @Param("invoiceId", ParseUUIDPipe) id: string,
    @Param("paymentId", ParseUUIDPipe) paymentId: string,
    @Body(new ZodValidationPipe(paymentReversalSchema)) body: { reason: string },
  ): Promise<Invoice> {
    return this.invoices.reversePayment(scopeOf(request), id, paymentId, body.reason);
  }

  @Get(":invoiceId/pdf")
  @Header("Cache-Control", "private, no-store")
  @RouteConfig(PDF_LIMIT)
  async pdf(
    @Req() request: CompanyRequest,
    @Param("invoiceId", ParseUUIDPipe) id: string,
  ): Promise<StreamableFile> {
    const doc = await this.invoices.get(scopeOf(request), id);
    return pdfFile({ ...doc, type: "invoice" });
  }
}
