import { All, Controller, Logger, Req, Res, VERSION_NEUTRAL } from "@nestjs/common";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { type FastifyReply, type FastifyRequest } from "fastify";
import { Cache } from "../../common/cache.module.js";
import { safeErrorText } from "../../common/safe-error.js";
import { OAuthService } from "../oauth/oauth.service.js";
import { McpTools } from "./mcp.tools.js";

/** Calls one connection can make in ten minutes: a busy conversation stays far below, a runaway loop stops here. */
export const MCP_CALLS_PER_WINDOW = 300;
const WINDOW_SECONDS = 600;

/**
 * The MCP endpoint (Streamable HTTP, stateless): every request carries its bearer token and gets a fresh server
 * scoped to that token's user. No cookie is read here, so the origin check does not apply.
 */
@Controller({ path: "mcp", version: VERSION_NEUTRAL })
export class McpController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly tools: McpTools,
    private readonly cache: Cache,
  ) {}

  @All()
  async handle(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const caller = token ? await this.oauth.verifyAccess(token) : null;
    if (!caller) {
      // RFC 9728: tells the client where to find the sign-in, so "Connect" in Claude starts the OAuth flow.
      await reply
        .code(401)
        .header(
          "www-authenticate",
          `Bearer resource_metadata="${this.oauth.urls.resourceMetadata}"${token ? ', error="invalid_token"' : ""}`,
        )
        .send({ error: "invalid_token", error_description: "Connect your Nomos account to use this server" });
      return;
    }
    if ((await this.cache.count(`mcp:${caller.grantId}`, WINDOW_SECONDS)) > MCP_CALLS_PER_WINDOW) {
      await reply
        .code(429)
        .send({ error: "rate_limited", error_description: "Too many calls. Wait a few minutes." });
      return;
    }

    const server = this.tools.server(caller.userId, caller.grantId);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    reply.hijack();
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      // The reply is hijacked, so Nest's exception filters don't run: answer here if nothing was sent yet.
      Logger.error(`MCP request failed: ${safeErrorText(error)}`, "Mcp");
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { "content-type": "application/json" });
        reply.raw.end(JSON.stringify({ error: "server_error" }));
      }
    }
  }
}
