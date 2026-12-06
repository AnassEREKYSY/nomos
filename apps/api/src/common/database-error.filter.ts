import { type ArgumentsHost, Catch, HttpException, HttpStatus, Logger } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";

/** PostgreSQL error codes that mean "the request broke a rule", not "the server broke". */
const STATUS_BY_CODE: Record<string, [HttpStatus, string]> = {
  "23505": [HttpStatus.CONFLICT, "This conflicts with an existing record"],
  "23000": [HttpStatus.CONFLICT, "This change isn't allowed on this record"],
  "23514": [HttpStatus.CONFLICT, "This change breaks a rule of the record"],
  "23503": [HttpStatus.CONFLICT, "This refers to something that doesn't exist"],
  "22P02": [HttpStatus.BAD_REQUEST, "A value has the wrong format"],
};

function pgCode(error: unknown): string | undefined {
  for (let e: unknown = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

/**
 * The database is the last line of defence (triggers, constraints). When it refuses something the API's own
 * checks missed, the client gets a 4xx with a plain message instead of a 500, and the details stay in the logs.
 */
@Catch()
export class DatabaseErrorFilter extends BaseExceptionFilter {
  private readonly logger = new Logger("Database");

  override catch(exception: unknown, host: ArgumentsHost): void {
    const code = exception instanceof HttpException ? undefined : pgCode(exception);
    const mapped = code ? STATUS_BY_CODE[code] : undefined;
    if (!mapped) return super.catch(exception, host);
    this.logger.warn(`Refused by the database (${code}): ${(exception as Error).message}`);
    const [status, message] = mapped;
    return super.catch(new HttpException({ statusCode: status, message }, status), host);
  }
}
