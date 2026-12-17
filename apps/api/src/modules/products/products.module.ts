import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { CompaniesModule } from "../companies/companies.module.js";
import { ProductsController } from "./products.controller.js";
import { ProductsRepository } from "./products.repository.js";

@Module({
  imports: [AuthModule, CompaniesModule],
  controllers: [ProductsController],
  providers: [ProductsRepository],
  exports: [ProductsRepository],
})
export class ProductsModule {}
