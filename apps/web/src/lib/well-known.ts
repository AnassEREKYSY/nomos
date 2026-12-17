import "server-only";

/**
 * The OAuth discovery documents live at the site root, which the web app serves (nginx sends only /api to the
 * API). They are read from the API, so there is one source for them.
 */
export async function wellKnown(
  name: "oauth-authorization-server" | "oauth-protected-resource",
): Promise<Response> {
  const api = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
  const upstream = await fetch(`${api}/api/.well-known/${name}`, { cache: "no-store" });
  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=300",
      // Public metadata: browser-based MCP clients may read it too.
      "access-control-allow-origin": "*",
    },
  });
}
