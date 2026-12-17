import { lookup as dnsLookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";

/**
 * Client ID Metadata Documents: an app's client_id is an https URL where it publishes its name and redirect URIs.
 *
 * Fetching a URL someone else chose, from a server that hosts other apps, is the risky part. So: https on port
 * 443 only, a host name (never an IP literal), every resolved address must be public, the connection goes to the
 * address that was checked (no DNS rebinding), certificates are checked against the URL's host, no redirects, one
 * deadline of 5 seconds for everything (DNS included, so a server sending a byte at a time can't hold a request),
 * 16 KB at most.
 */
export interface ClientMetadata {
  clientId: string;
  name: string;
  redirectUris: string[];
}

const MAX_BYTES = 16_384;
const DEADLINE_MS = 5_000;

/** True for an address that is not on the public internet: loopback, private, link-local, CGNAT, reserved. */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number) as [number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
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
    // NAT64 and 6to4 wrap IPv4 addresses, private ones included.
    v6.startsWith("64:ff9b:") ||
    v6.startsWith("2002:") ||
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

export interface FetchOptions {
  resolve?: Resolver;
  /** Tests only: a local server is private, self-signed and on another port. Production uses the defaults. */
  allowAddress?: (address: string) => boolean;
  ca?: string | Buffer;
  port?: number;
  deadlineMs?: number;
}

const systemResolver: Resolver = (host) => dnsLookup(host, { all: true });

type ListCallback = (error: null, list: { address: string; family: number }[]) => void;

/** Fetches and checks a metadata document. Throws with a reason that is only ever logged. */
export async function fetchClientMetadata(
  clientId: string,
  options: FetchOptions = {},
): Promise<ClientMetadata> {
  if (!isMetadataUrl(clientId)) throw new Error("not a metadata URL");
  const url = new URL(clientId);
  const allowed = options.allowAddress ?? ((address: string) => !isPrivateAddress(address));
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), options.deadlineMs ?? DEADLINE_MS);
  const expired = new Promise<never>((_, fail) =>
    controller.signal.addEventListener("abort", () => fail(new Error("timed out"))),
  );
  expired.catch(() => undefined);
  try {
    const addresses = await Promise.race([(options.resolve ?? systemResolver)(url.hostname), expired]);
    if (addresses.length === 0 || !addresses.every((entry) => allowed(entry.address))) {
      throw new Error("resolves to a non-public address");
    }
    const target = addresses[0] as { address: string; family: number };
    const fetched = new Promise<string>((done, fail) => {
      const req = request(
        {
          host: url.hostname,
          servername: url.hostname,
          port: options.port ?? 443,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          headers: { accept: "application/json" },
          signal: controller.signal,
          ...(options.ca ? { ca: options.ca } : {}),
          // Always the address checked above, whatever DNS would answer a second time. Node 22 asks for a list
          // (all: true, for its happy-eyeballs connect), other paths for a single address.
          lookup: (_host, lookupOptions, callback) => {
            if ((lookupOptions as { all?: boolean }).all) {
              (callback as unknown as ListCallback)(null, [target]);
            } else {
              callback(null, target.address, target.family);
            }
          },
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
      req.on("error", (error) => fail(controller.signal.aborted ? new Error("timed out") : error));
      req.end();
    });
    const body = await Promise.race([fetched, expired]);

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
  } finally {
    clearTimeout(deadline);
  }
}
