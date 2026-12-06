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
  type Product,
  type CreateProductInput,
  type ListQuery,
  type Page,
  type UpdateProductInput,
  createProductSchema,
  listQuerySchema,
  updateProductSchema,
} from "@nomos/shared";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { SessionGuard } from "../auth/session.guard.js";
import { CompanyGuard, type CompanyRequest } from "../companies/company.guard.js";
import { ProductsRepository } from "./products.repository.js";

const scopeOf = (request: CompanyRequest) => ({ companyId: request.companyId, userId: request.user.id });

/** A company's products and services. CompanyGuard has checked the membership before any of these runs. */
@Controller({ path: "companies/:companyId/products", version: "1" })
@UseGuards(SessionGuard, CompanyGuard)
export class ProductsController {
  constructor(private readonly products: ProductsRepository) {}

  @Get()
  list(
    @Req() request: CompanyRequest,
    @Query(new ZodValidationPipe(listQuerySchema)) query: ListQuery,
  ): Promise<Page<Product>> {
    return this.products.list(scopeOf(request), query);
  }

  @Post()
  create(
    @Req() request: CompanyRequest,
    @Body(new ZodValidationPipe(createProductSchema)) body: CreateProductInput,
  ): Promise<Product> {
    return this.products.create(scopeOf(request), body);
  }

  @Get(":productId")
  get(
    @Req() request: CompanyRequest,
    @Param("productId", ParseUUIDPipe) productId: string,
  ): Promise<Product> {
    return this.products.get(scopeOf(request), productId);
  }

  @Patch(":productId")
  update(
    @Req() request: CompanyRequest,
    @Param("productId", ParseUUIDPipe) productId: string,
    @Body(new ZodValidationPipe(updateProductSchema)) body: UpdateProductInput,
  ): Promise<Product> {
    return this.products.update(scopeOf(request), productId, body);
  }

  @Post(":productId/archive")
  @HttpCode(200)
  archive(
    @Req() request: CompanyRequest,
    @Param("productId", ParseUUIDPipe) productId: string,
  ): Promise<Product> {
    return this.products.setArchived(scopeOf(request), productId, true);
  }

  @Post(":productId/restore")
  @HttpCode(200)
  restore(
    @Req() request: CompanyRequest,
    @Param("productId", ParseUUIDPipe) productId: string,
  ): Promise<Product> {
    return this.products.setArchived(scopeOf(request), productId, false);
  }
}
