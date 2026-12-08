import {
  type ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
} from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { isQueryError, pgCode, safeErrorText } from "./safe-error.js";

/** PostgreSQL error codes that mean "the request broke a rule", not "the server broke". */
const STATUS_BY_CODE: Record<string, [HttpStatus, string]> = {
  "23505": [HttpStatus.CONFLICT, "This conflicts with an existing record"],
  "23000": [HttpStatus.CONFLICT, "This change isn't allowed on this record"],
  "23514": [HttpStatus.CONFLICT, "This change breaks a rule of the record"],
  "23503": [HttpStatus.CONFLICT, "This refers to something that doesn't exist"],
  "22P02": [HttpStatus.BAD_REQUEST, "A value has the wrong format"],
};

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
    if (!mapped) {
      if (!code && !isQueryError(exception)) return super.catch(exception, host);
      // An unexpected database error: logged without the query text, which holds personal data.
      this.logger.error(`Query failed: ${safeErrorText(exception)}`);
      return super.catch(new InternalServerErrorException(), host);
    }
    this.logger.warn(`Refused by the database: ${safeErrorText(exception)}`);
    const [status, message] = mapped;
    return super.catch(new HttpException({ statusCode: status, message }, status), host);
  }
}
