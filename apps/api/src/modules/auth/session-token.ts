import { createHash, randomBytes } from "node:crypto";

/**
 * In production the cookie carries the __Host- prefix: the browser then refuses it unless it is Secure, set for
 * path "/" and bound to this exact host, so no subdomain on the same server (the VPS hosts other apps) can set or
 * overwrite it. Read once from NODE_ENV, the same variable the env schema checks.
 */
export const SESSION_COOKIE =
  process.env.NODE_ENV === "production" ? "__Host-nomos_session" : "nomos_session";

/** 256 bits of randomness, URL-safe. Only the browser ever holds it. */
export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/** What the database stores: a leaked table does not give usable tokens. */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
