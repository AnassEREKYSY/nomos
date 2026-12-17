import { type FastifyReply, type FastifyRequest } from "fastify";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/**
 * Called by MCP clients from their own servers, with a bearer token and no Origin header. None of them reads the
 * session cookie, so a forged cross-site request would carry nothing they accept.
 */
const TOKEN_ROUTES = /^\/api\/(mcp|oauth\/(token|register|revoke))\/?(\?|$)/;

/**
 * CSRF protection for cookie-authenticated requests: a state-changing request must come from the web origin.
 * Browsers always send Origin on cross-site POST/PUT/PATCH/DELETE, and a page cannot forge it.
 * Server-side calls from the web app set Origin explicitly.
 */
export function originCheck(allowedOrigin: string) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (SAFE_METHODS.has(request.method) || TOKEN_ROUTES.test(request.url)) return;
    if (request.headers.origin !== allowedOrigin) {
      await reply.code(403).send({ statusCode: 403, message: "Request origin not allowed" });
    }
  };
}
