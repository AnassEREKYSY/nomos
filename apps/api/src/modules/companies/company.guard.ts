import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { type CompanySummary } from "@nomos/shared";
import { type AuthenticatedRequest } from "../auth/session.guard.js";
import { CompaniesRepository } from "./companies.repository.js";

export type CompanyRequest = AuthenticatedRequest & {
  companyId: string;
  companyRole: CompanySummary["role"];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs after SessionGuard on every company-scoped route (/companies/:companyId/...). It verifies the membership
 * before the company id is ever used as tenant context: the database trusts that id, so the API must not.
 */
@Injectable()
export class CompanyGuard implements CanActivate {
  constructor(private readonly companies: CompaniesRepository) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<CompanyRequest & { params: { companyId?: string } }>();
    const companyId = request.params.companyId;
    // Same answer for a malformed id, an unknown company and someone else's company: no probing.
    const role =
      companyId && UUID.test(companyId) ? await this.companies.findRole(request.user.id, companyId) : null;
    if (!companyId || !role) throw new ForbiddenException("You don't have access to this company");
    request.companyId = companyId;
    request.companyRole = role;
    return true;
  }
}
