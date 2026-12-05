import { createHash, randomBytes } from "node:crypto";

export const SESSION_COOKIE = "nomos_session";

/** 256 bits of randomness, URL-safe. Only the browser ever holds it. */
export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/** What the database stores: a leaked table does not give usable tokens. */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
