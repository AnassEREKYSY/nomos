import { lookup as dnsLookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";

/**
 * Client ID Metadata Documents: an app's client_id is an https URL where it publishes its name and redirect URIs.
 * The identity is that URL's host, which nobody else can publish on, so "claude.ai" really means Claude.
 *
 * Fetching a URL someone else chose, from a server that hosts other apps, is the risky part. So: https on port
 * 443 only, a host name (never an IP literal), every resolved address must be public, the connection goes to the
 * address that was checked (no DNS rebinding), no redirects, 5 seconds, 16 KB.
 */
export interface ClientMetadata {
  clientId: string;
  name: string;
  redirectUris: string[];
}

const MAX_BYTES = 16_384;
const TIMEOUT_MS = 5_000;

/** True for an address that is not on the public internet: loopback, private, link-local, CGNAT, reserved. */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = address.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (mapped) return isPrivateAddress(mapped[1] as string);
  return (
    v6 === "::" ||
    v6 === "::1" ||
    v6.startsWith("fc") ||
    v6.startsWith("fd") ||
    v6.startsWith("fe8") ||
    v6.startsWith("fe9") ||
    v6.startsWith("fea") ||
    v6.startsWith("feb") ||
    v6.startsWith("ff")
  );
}

/** A client_id that is a metadata document URL, as the draft allows it: https, a path, no fragment or credentials. */
export function isMetadataUrl(clientId: string): boolean {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    (url.port === "" || url.port === "443") &&
    url.pathname !== "/" &&
    !url.hash &&
    !url.username &&
    !url.password &&
    isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0 &&
    clientId.length <= 500
  );
}

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
const systemResolver: Resolver = (host) => dnsLookup(host, { all: true });

/** Fetches and checks a metadata document. Throws with a reason the consent page never shows (only logs). */
export async function fetchClientMetadata(
  clientId: string,
  resolve: Resolver = systemResolver,
): Promise<ClientMetadata> {
  if (!isMetadataUrl(clientId)) throw new Error("not a metadata URL");
  const url = new URL(clientId);
  const addresses = await resolve(url.hostname);
  if (addresses.length === 0 || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error("resolves to a non-public address");
  }
  const target = addresses[0] as { address: string; family: number };

  const body = await new Promise<string>((done, fail) => {
    const req = request(
      {
        host: url.hostname,
        servername: url.hostname,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: { accept: "application/json" },
        timeout: TIMEOUT_MS,
        // The address checked above, whatever DNS answers a second time.
        lookup: (_host, _options, callback) => callback(null, target.address, target.family),
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          fail(new Error(`answered ${res.statusCode}`));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            req.destroy(new Error("document too large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
        res.on("error", fail);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", fail);
    req.end();
  });

  const doc = JSON.parse(body) as Record<string, unknown>;
  if (doc.client_id !== clientId) throw new Error("client_id in the document does not match its URL");
  const uris = doc.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > 10 ||
    !uris.every((uri) => typeof uri === "string")
  ) {
    throw new Error("redirect_uris missing or invalid");
  }
  const method = doc.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") throw new Error("only public clients");
  const name = typeof doc.client_name === "string" ? doc.client_name : url.hostname;
  return { clientId, name, redirectUris: uris as string[] };
}
