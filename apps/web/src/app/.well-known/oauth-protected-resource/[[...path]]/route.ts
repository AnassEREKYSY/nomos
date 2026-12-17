import { wellKnown } from "@/lib/well-known";

export const dynamic = "force-dynamic";

/** RFC 9728 path insertion: /.well-known/oauth-protected-resource/api/mcp answers for the MCP endpoint. */
export function GET(): Promise<Response> {
  return wellKnown("oauth-protected-resource");
}
