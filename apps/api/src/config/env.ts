import { z } from "zod";

const origin = z
  .url()
  .refine((value) => !value.endsWith("/"), "must not end with a slash (CORS compares origins exactly)");

/**
 * TRUST_PROXY tells Fastify which hops may set X-Forwarded-* headers.
 * "false" (default): trust nobody. A number: trust that many hops (1 = the Nginx in front of the API).
 * Otherwise: a comma-separated list of proxy IPs or CIDRs.
 */
const trustProxy = z
  .string()
  .default("false")
  .transform((value): false | number | string[] => {
    const trimmed = value.trim();
    if (trimmed === "false" || trimmed === "") return false;
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    return trimmed.split(",").map((entry) => entry.trim());
  });

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    WEB_ORIGIN: origin.optional(),
    TRUST_PROXY: trustProxy,
    LOG_LEVEL: z.enum(["error", "warn", "log", "debug", "verbose"]).default("log"),
  })
  .transform((env, ctx) => {
    if (!env.WEB_ORIGIN && env.NODE_ENV === "production") {
      ctx.addIssue({ code: "custom", path: ["WEB_ORIGIN"], message: "is required in production" });
      return z.NEVER;
    }
    return { ...env, WEB_ORIGIN: env.WEB_ORIGIN ?? "http://localhost:3000" };
  });

export type Env = z.infer<typeof envSchema>;

/** Validates process.env once at startup: the API refuses to boot with a bad configuration. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}
