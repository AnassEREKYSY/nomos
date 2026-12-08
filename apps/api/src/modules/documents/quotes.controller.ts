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
  type QuoteDecision,
  type QuoteListQuery,
  type DocumentSummary,
  type Quote,
  type QuoteDraftInput,
  type Page,
  quoteDecisionSchema,
  quoteListQuerySchema,
  quoteDraftSchema,
  type DepositRequest,
  depositRequestSchema,
} from "@nomos/shared";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { SessionGuard } from "../auth/session.guard.js";
import { CompanyGuard, type CompanyRequest } from "../companies/company.guard.js";
import { PDF_LIMIT, pdfFile } from "./pdf/pdf-file.js";
import { QuotesService } from "./quotes.service.js";

const scopeOf = (request: CompanyRequest) => ({ companyId: request.companyId, userId: request.user.id });

/** Quotes. A draft is replaced whole (PUT); once sent it is frozen, and can be accepted, refused or invoiced. */
@Controller({ path: "companies/:companyId/quotes", version: "1" })
@UseGuards(SessionGuard, CompanyGuard)
export class QuotesController {
  constructor(private readonly quotes: QuotesService) {}

  @Get()
  list(
    @Req() request: CompanyRequest,
    @Query(new ZodValidationPipe(quoteListQuerySchema)) query: QuoteListQuery,
  ): Promise<Page<DocumentSummary>> {
    return this.quotes.list(scopeOf(request), query);
  }

  @Post()
  create(
    @Req() request: CompanyRequest,
    @Body(new ZodValidationPipe(quoteDraftSchema)) body: QuoteDraftInput,
  ): Promise<Quote> {
    return this.quotes.createDraft(scopeOf(request), body);
  }

  @Get(":quoteId")
  get(@Req() request: CompanyRequest, @Param("quoteId", ParseUUIDPipe) id: string): Promise<Quote> {
    return this.quotes.get(scopeOf(request), id);
  }

  @Put(":quoteId")
  update(
    @Req() request: CompanyRequest,
    @Headers("if-match") ifMatch: string | undefined,
    @Param("quoteId", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(quoteDraftSchema)) body: QuoteDraftInput,
  ): Promise<Quote> {
    return this.quotes.updateDraft(scopeOf(request), id, body, ifMatch);
  }

  @Delete(":quoteId")
  @HttpCode(204)
  remove(@Req() request: CompanyRequest, @Param("quoteId", ParseUUIDPipe) id: string): Promise<void> {
    return this.quotes.deleteDraft(scopeOf(request), id);
  }

  @Post(":quoteId/send")
  @HttpCode(200)
  send(@Req() request: CompanyRequest, @Param("quoteId", ParseUUIDPipe) id: string): Promise<Quote> {
    return this.quotes.send(scopeOf(request), id);
  }

  @Post(":quoteId/decision")
  @HttpCode(200)
  decide(
    @Req() request: CompanyRequest,
    @Param("quoteId", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(quoteDecisionSchema)) body: QuoteDecision,
  ): Promise<Quote> {
    return this.quotes.decide(scopeOf(request), id, body.decision);
  }

  /** Creates the invoice draft for this quote and answers with its id. */
  @Post(":quoteId/invoice")
  convert(
    @Req() request: CompanyRequest,
    @Param("quoteId", ParseUUIDPipe) id: string,
  ): Promise<{ invoiceId: string }> {
    return this.quotes.convert(scopeOf(request), id);
  }

  /** A deposit invoice draft on this quote (a share or an amount), and its id. */
  @Post(":quoteId/deposit")
  deposit(
    @Req() request: CompanyRequest,
    @Param("quoteId", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(depositRequestSchema)) body: DepositRequest,
  ): Promise<{ invoiceId: string }> {
    return this.quotes.requestDeposit(scopeOf(request), id, body);
  }

  /** The PDF, from the frozen document once issued. A draft gets a watermark. */
  @Get(":quoteId/pdf")
  @Header("Cache-Control", "private, no-store")
  @RouteConfig(PDF_LIMIT)
  async pdf(
    @Req() request: CompanyRequest,
    @Param("quoteId", ParseUUIDPipe) id: string,
  ): Promise<StreamableFile> {
    const doc = await this.quotes.get(scopeOf(request), id);
    return pdfFile({ ...doc, type: "quote" });
  }
}
