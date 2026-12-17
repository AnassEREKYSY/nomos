import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { CompaniesModule } from "../companies/companies.module.js";
import { ClientsController } from "./clients.controller.js";
import { ClientsRepository } from "./clients.repository.js";

@Module({
  imports: [AuthModule, CompaniesModule],
  controllers: [ClientsController],
  providers: [ClientsRepository],
  exports: [ClientsRepository],
})
export class ClientsModule {}
