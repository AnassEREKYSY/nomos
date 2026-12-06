import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  type Client,
  type CreateClientInput,
  type ListQuery,
  type Page,
  type UpdateClientInput,
  createClientSchema,
  listQuerySchema,
  updateClientSchema,
} from "@nomos/shared";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { SessionGuard } from "../auth/session.guard.js";
import { CompanyGuard, type CompanyRequest } from "../companies/company.guard.js";
import { ClientsRepository } from "./clients.repository.js";

const scopeOf = (request: CompanyRequest) => ({ companyId: request.companyId, userId: request.user.id });

/** A company's clients. CompanyGuard has checked the membership before any of these runs. */
@Controller({ path: "companies/:companyId/clients", version: "1" })
@UseGuards(SessionGuard, CompanyGuard)
export class ClientsController {
  constructor(private readonly clients: ClientsRepository) {}

  @Get()
  list(
    @Req() request: CompanyRequest,
    @Query(new ZodValidationPipe(listQuerySchema)) query: ListQuery,
  ): Promise<Page<Client>> {
    return this.clients.list(scopeOf(request), query);
  }

  @Post()
  create(
    @Req() request: CompanyRequest,
    @Body(new ZodValidationPipe(createClientSchema)) body: CreateClientInput,
  ): Promise<Client> {
    return this.clients.create(scopeOf(request), body);
  }

  @Get(":clientId")
  get(@Req() request: CompanyRequest, @Param("clientId", ParseUUIDPipe) clientId: string): Promise<Client> {
    return this.clients.get(scopeOf(request), clientId);
  }

  @Patch(":clientId")
  update(
    @Req() request: CompanyRequest,
    @Param("clientId", ParseUUIDPipe) clientId: string,
    @Body(new ZodValidationPipe(updateClientSchema)) body: UpdateClientInput,
  ): Promise<Client> {
    return this.clients.update(scopeOf(request), clientId, body);
  }

  @Post(":clientId/archive")
  @HttpCode(200)
  archive(
    @Req() request: CompanyRequest,
    @Param("clientId", ParseUUIDPipe) clientId: string,
  ): Promise<Client> {
    return this.clients.setArchived(scopeOf(request), clientId, true);
  }

  @Post(":clientId/restore")
  @HttpCode(200)
  restore(
    @Req() request: CompanyRequest,
    @Param("clientId", ParseUUIDPipe) clientId: string,
  ): Promise<Client> {
    return this.clients.setArchived(scopeOf(request), clientId, false);
  }
}
