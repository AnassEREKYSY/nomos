import { Module, type OnApplicationBootstrap } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { CompaniesModule } from "../companies/companies.module.js";
import { RulesModule } from "../rules/rules.module.js";
import { DocumentContext } from "./document-context.js";
import { InvoicesController } from "./invoices.controller.js";
import { loadFonts } from "./pdf/document-pdf.js";
import { InvoicesRepository } from "./invoices.repository.js";
import { InvoicesService } from "./invoices.service.js";
import { QuotesController } from "./quotes.controller.js";
import { QuotesRepository } from "./quotes.repository.js";
import { QuotesService } from "./quotes.service.js";

/** Quotes, invoices and credit notes: one module, since they share numbering, totals, parties and mentions. */
@Module({
  imports: [AuthModule, CompaniesModule, RulesModule],
  controllers: [InvoicesController, QuotesController],
  providers: [DocumentContext, InvoicesRepository, InvoicesService, QuotesRepository, QuotesService],
  exports: [DocumentContext, InvoicesService, QuotesService],
})
export class DocumentsModule implements OnApplicationBootstrap {
  onApplicationBootstrap(): void {
    loadFonts();
  }
}
