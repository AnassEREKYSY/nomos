import { type NextRequest, NextResponse } from "next/server";
import { buildCsp, newNonce } from "./lib/csp";

/** The API names it __Host-nomos_session in production (HTTPS only) and nomos_session elsewhere. */
const SESSION_COOKIES = ["__Host-nomos_session", "nomos_session"];
// The two email-link pages work without a session: the link may open in another browser.
const PUBLIC_PATHS = new Set([
  "/sign-in",
  "/sign-up",
  "/verify-email",
  "/unlock",
  "/change-email",
  "/forgot-password",
  "/reset-password",
  "/secure-account",
  "/privacy",
]);

/** Read at runtime, so one built image works in every environment. */
function apiOrigin(): string {
  return process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
}

/**
 * Runs before every request.
 * - /api/*: forwarded to the API, so the browser only ever talks to this origin and the cookie stays first-party.
 * - pages: a fresh CSP nonce, and visitors without a session cookie go to sign-in. The cookie is only checked
 *   for presence here; the API decides whether it is valid.
 */
export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return NextResponse.rewrite(new URL(`${pathname}${search}`, apiOrigin()));
  }

  // OAuth discovery documents: read by MCP clients from their own servers, without any cookie.
  if (pathname.startsWith("/.well-known/oauth-")) return NextResponse.next();

  if (!SESSION_COOKIES.some((name) => request.cookies.has(name)) && !PUBLIC_PATHS.has(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/sign-in";
    // An app asking for access: after sign-in, come back to its consent page with the same request.
    url.search = pathname === "/oauth/authorize" ? `?next=${encodeURIComponent(`${pathname}${search}`)}` : "";
    return NextResponse.redirect(url);
  }

  const nonce = newNonce();
  const csp = buildCsp(nonce, process.env.NODE_ENV !== "production");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  // Everything except Next's static assets, the tab icons (shown on the sign-in page too) and prefetches.
  matcher: [
    {
      // Anchored: only those exact files skip the proxy, never a page whose path merely starts like one.
      source: "/((?!_next/static/|_next/image$|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$).*)",
      missing: [{ type: "header", key: "next-router-prefetch" }],
    },
  ],
};
