import { Module } from "@nestjs/common";
import { ClientsModule } from "../clients/clients.module.js";
import { CompaniesModule } from "../companies/companies.module.js";
import { DocumentsModule } from "../documents/documents.module.js";
import { OAuthModule } from "../oauth/oauth.module.js";
import { OverviewModule } from "../overview/overview.module.js";
import { ProductsModule } from "../products/products.module.js";
import { McpController } from "./mcp.controller.js";
import { McpTools } from "./mcp.tools.js";

@Module({
  imports: [OAuthModule, CompaniesModule, DocumentsModule, OverviewModule, ClientsModule, ProductsModule],
  controllers: [McpController],
  providers: [McpTools],
})
export class McpModule {}
