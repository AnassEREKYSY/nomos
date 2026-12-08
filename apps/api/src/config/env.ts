import { isIP } from "node:net";
import { z } from "zod";

const origin = z
  .url()
  .refine((value) => !value.endsWith("/"), {
    message: "must not end with a slash (CORS compares origins exactly)",
    abort: true,
  })
  .refine((value) => URL.canParse(value) && new URL(value).origin === value, {
    message: "must be an origin only: scheme, host and port",
    abort: true,
  });

/** "10.0.0.1", "10.0.0.0/8", "::1" or "fd00::/8": a real IP, with an optional prefix in range. */
function isIpOrCidr(entry: string): boolean {
  const [address = "", prefix, extra] = entry.split("/");
  const version = isIP(address);
  if (version === 0 || extra !== undefined) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (version === 4 ? 32 : 128);
}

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
  })
  .refine(
    (value) => !Array.isArray(value) || value.every(isIpOrCidr),
    "must be false, a hop count, or a comma-separated list of IPs/CIDRs",
  );

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    WEB_ORIGIN: origin.optional(),
    TRUST_PROXY: trustProxy,
    LOG_LEVEL: z.enum(["error", "warn", "log", "debug", "verbose"]).default("log"),
    DATABASE_URL: z.string().optional(),
    /** Optional in development and tests (rate limits then live in memory), required in production. */
    REDIS_URL: z.string().optional(),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    /** A session unused for this many days ends, whatever its absolute expiry. */
    SESSION_IDLE_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    /**
     * Email provider for reminders, as an SMTP URL (smtps://user:password@host:465). Any provider works; Brevo has
     * a free plan. Without it, reminders are kept as "not sent" with a reason, never reported as sent.
     */
    // An empty value means "not set": Docker Compose passes an unset variable from the server's .env that way.
    SMTP_URL: z.preprocess(emptyToUndefined, z.url().optional()),
    /** The sender address, on a domain the provider has verified. Shown as "Company via Nomos". */
    MAIL_FROM: z.preprocess(emptyToUndefined, z.email("must be an email address").optional()),
    /** Where operational alerts go (Redis close to full). Optional: without it they are only logged. */
    OPS_ALERT_EMAIL: z.preprocess(emptyToUndefined, z.email("must be an email address").optional()),
    /** When the worker looks for invoices to chase (cron, UTC). Default: five past every hour. */
    REMINDER_SCAN_CRON: z.string().default("5 * * * *"),
  })
  .transform((env, ctx) => {
    if (env.NODE_ENV === "production") {
      for (const key of ["WEB_ORIGIN", "DATABASE_URL", "REDIS_URL"] as const) {
        if (!env[key]) ctx.addIssue({ code: "custom", path: [key], message: "is required in production" });
      }
      if (!env.WEB_ORIGIN || !env.DATABASE_URL || !env.REDIS_URL) return z.NEVER;
    }
    if (env.SMTP_URL && !env.MAIL_FROM) {
      ctx.addIssue({ code: "custom", path: ["MAIL_FROM"], message: "is required when SMTP_URL is set" });
      return z.NEVER;
    }
    return {
      ...env,
      WEB_ORIGIN: env.WEB_ORIGIN ?? "http://localhost:3000",
      DATABASE_URL: env.DATABASE_URL ?? "postgres://nomos_api@127.0.0.1:5432/nomos",
    };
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
