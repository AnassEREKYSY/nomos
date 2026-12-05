import { BadRequestException, type PipeTransform } from "@nestjs/common";
import { type ZodType } from "zod";

/** Validates and normalises a request body with a shared Zod schema. Unknown keys are dropped. */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        message: "Some fields are not valid",
        issues: result.error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })),
      });
    }
    return result.data;
  }
}
