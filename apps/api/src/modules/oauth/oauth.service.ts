import { Inject, Injectable, Logger } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { ENV } from "../../config/config.module.js";
import { type Env } from "../../config/env.js";
import { type ClientMetadata, fetchClientMetadata, isMetadataUrl } from "./client-metadata.js";
import { type ClientRow, OAuthRepository } from "./oauth.repository.js";

export const SCOPE = "nomos";
const CODE_TTL_MS = 10 * 60_000;
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_MS = 30 * 24 * 3600_000;
const MAX_REDIRECT_URIS = 5;

/** An OAuth error, answered as { error, error_description } with the status the spec gives it. */
export class OAuthError extends Error {
  constructor(
    readonly code: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state?: string;
  resource?: string;
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;

/**
 * Public URLs of the MCP connection. The web origin is the issuer: nginx sends /api/* to the API and the rest to
 * the web app, so metadata at the root is served by the web app with these same values.
 */
export function oauthUrls(origin: string) {
  return {
    issuer: origin,
    mcp: `${origin}/api/mcp`,
    resourceMetadata: `${origin}/api/.well-known/oauth-protected-resource`,
    authorize: `${origin}/oauth/authorize`,
    token: `${origin}/api/oauth/token`,
    register: `${origin}/api/oauth/register`,
    revoke: `${origin}/api/oauth/revoke`,
  };
}

export function authorizationServerMetadata(origin: string) {
  const urls = oauthUrls(origin);
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    revocation_endpoint: urls.revoke,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
    // Apps may name themselves by an https URL that publishes their details (Client ID Metadata Documents).
    client_id_metadata_document_supported: true,
  };
}

export function protectedResourceMetadata(origin: string) {
  const urls = oauthUrls(origin);
  return {
    resource: urls.mcp,
    authorization_servers: [urls.issuer],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Nomos",
  };
}

/**
 * A redirect URI an app may register: https, or http on this machine only (desktop apps and local agents). Never
 * a fragment, never credentials in the URL.
 */
export function acceptableRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/** Where Anthropic's apps send people back: the only apps the consent page calls verified. */
const VERIFIED_HOSTS = new Set(["claude.ai", "claude.com"]);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The exact metadata documents Anthropic publishes for its apps. Pinned, not the whole domain: claude.ai also
 * serves content people publish, and this one label is what the consent page's warning rests on.
 */
const VERIFIED_METADATA_URLS = new Set(["https://claude.ai/oauth/claude-code-client-metadata"]);

/**
 * How the consent page should present an app. Claude's own published documents are Claude wherever they send
 * people back (Claude Code uses this computer); every other app goes by where it sends people back.
 */
export function trustOf(redirectUri: string, clientId = ""): "verified" | "local" | "unverified" {
  if (VERIFIED_METADATA_URLS.has(clientId)) return "verified";
  const host = new URL(redirectUri).hostname;
  if (VERIFIED_HOSTS.has(host)) return "verified";
  return LOOPBACK.has(host) ? "local" : "unverified";
}

/**
 * Letters that look like Latin ones, in both cases (Cyrillic, Greek, IPA small capitals), and the digits and signs
 * people swap in. Looked up before lowercasing, so a capital look-alike can't lowercase into something unlisted.
 */
const LOOKALIKES: Record<string, string> = {
  а: "a",
  А: "a",
  в: "b",
  В: "b",
  с: "c",
  С: "c",
  е: "e",
  Е: "e",
  к: "k",
  К: "k",
  м: "m",
  М: "m",
  н: "h",
  Н: "h",
  о: "o",
  О: "o",
  р: "p",
  Р: "p",
  т: "t",
  Т: "t",
  х: "x",
  Х: "x",
  у: "y",
  У: "y",
  і: "i",
  І: "i",
  ј: "j",
  Ј: "j",
  ѕ: "s",
  Ѕ: "s",
  һ: "h",
  ԁ: "d",
  ӏ: "l",
  Ӏ: "l",
  И: "n",
  и: "n",
  п: "n",
  л: "l",
  α: "a",
  Α: "a",
  β: "b",
  Β: "b",
  ε: "e",
  Ε: "e",
  ζ: "z",
  Ζ: "z",
  η: "n",
  Η: "h",
  ι: "i",
  Ι: "i",
  κ: "k",
  Κ: "k",
  μ: "m",
  Μ: "m",
  ν: "v",
  Ν: "n",
  ο: "o",
  Ο: "o",
  ρ: "p",
  Ρ: "p",
  τ: "t",
  Τ: "t",
  χ: "x",
  Χ: "x",
  υ: "u",
  ʟ: "l",
  ɑ: "a",
  ɩ: "i",
  ɪ: "i",
  ɴ: "n",
  ᴍ: "m",
  ᴏ: "o",
  ꜱ: "s",
  ᴄ: "c",
  ᴅ: "d",
  ᴇ: "e",
  ᴜ: "u",
  "0": "o",
  "1": "l",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
  "|": "l",
  "!": "i",
};

/**
 * What each word of a name looks like, as plain lowercase letters: accents off, look-alikes and swapped digits
 * mapped, everything else dropped. "C1аude", "ΝOMOS" and "Ｃｌａｕｄｅ" all become what they imitate.
 */
export function nameWords(name: string): string[] {
  return (
    name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      // Words end at spaces, punctuation and symbols, except the signs people swap in for letters.
      .split(/(?:(?![@$|!])[\s\p{P}\p{S}])+/u)
      .map((word) =>
        [...word]
          .map((char) => LOOKALIKES[char] ?? LOOKALIKES[char.toLowerCase()] ?? char.toLowerCase())
          .join("")
          .replace(/[^a-z]/g, ""),
      )
      .filter(Boolean)
  );
}

/**
 * Latin mixed with an alphabet whose letters copy Latin ones (Cyrillic, Greek, Armenian, Cherokee, Lisu, Coptic):
 * the classic disguise, and never needed for a real app name.
 */
export function mixesScripts(name: string): boolean {
  return (
    /\p{Script=Latin}/u.test(name) &&
    /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Lisu}\p{Script=Coptic}]/u.test(
      name,
    )
  );
}

/** Control characters and surrounding spaces out, length capped: it is shown to the user as the app's name. */
export function cleanName(raw: string): string {
  return raw
    .replace(/\p{Cc}/gu, "")
    .trim()
    .slice(0, 80);
}

/**
 * Registration is open, so a name proves nothing. Names people trust can't be borrowed: never "Nomos", and "Claude"
 * only for an app that sends people back to Claude or to this computer (Claude Code and Claude Desktop's local
 * proxy sign in through a loopback address: the code never leaves the user's machine), or that is named by a
 * metadata URL on Claude's own domains. Words end at spaces and punctuation; "Autónomos" or
 * "Gastronomos" stay possible.
 */
export function reservedName(name: string, redirectUris: string[], clientId = ""): boolean {
  if (mixesScripts(name)) return true;
  const words = nameWords(name);
  const joined = words.join("");
  // From any word on, the letters spell a name starting with "nomos" ("Pay-Nomos", "Nomo s", "N.0.m.o.s").
  if (words.some((_, i) => words.slice(i).join("").startsWith("nomos"))) return true;
  return (
    /claude|anthropic/.test(joined) && redirectUris.some((uri) => trustOf(uri, clientId) === "unverified")
  );
}

/**
 * Whether a requested redirect is one the app registered. Exact, except for apps on this computer: a loopback
 * address matches on any port (RFC 8252), since a native app like Claude Code listens on a random free port and
 * publishes its address without one. Scheme, host, path and query must still match.
 */
export function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  let a: URL;
  let b: URL;
  try {
    a = new URL(registered);
    b = new URL(requested);
  } catch {
    return false;
  }
  return (
    a.protocol === "http:" &&
    b.protocol === "http:" &&
    LOOPBACK.has(a.hostname) &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search &&
    !b.hash &&
    !b.username &&
    !b.password
  );
}

/** OAuth 2.1 for MCP clients: open registration, PKCE-only public clients, short access tokens, rotating refresh. */
@Injectable()
export class OAuthService {
  constructor(
    private readonly repository: OAuthRepository,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Replaced in tests: the network is not part of them. */
  metadataFetcher: (clientId: string) => Promise<ClientMetadata> = fetchClientMetadata;

  get urls() {
    return oauthUrls(this.env.WEB_ORIGIN);
  }

  /**
   * A client by its id. A metadata-document client is fetched on first use and refreshed after a day; a document
   * that can't be fetched or breaks a rule makes the app unknown, never trusted.
   */
  private async client(clientId: string): Promise<ClientRow | null> {
    if (!isMetadataUrl(clientId)) return this.repository.findClient(clientId);
    const stored = await this.repository.findClient(clientId);
    const age = stored ? Date.now() - stored.createdAt.getTime() : Infinity;
    if (stored && age < 24 * 3600_000) return stored;
    // A document that just failed isn't fetched again for a minute: consent pages don't each wait 5 seconds.
    const failed = this.failures.get(clientId);
    if (failed && failed.until <= Date.now()) this.failures.delete(clientId);
    let outcome: Awaited<ReturnType<OAuthService["refresh"]>>;
    if (failed && failed.until > Date.now()) {
      outcome = failed.outcome;
    } else {
      // One fetch at a time per document, however many consent pages ask for it at once.
      let pending = this.fetching.get(clientId);
      if (!pending) {
        pending = this.refresh(clientId).finally(() => this.fetching.delete(clientId));
        this.fetching.set(clientId, pending);
      }
      outcome = await pending;
      if (outcome === "unreachable" || outcome === "refused") {
        // Keys are URLs people choose: the map never grows past a bound.
        if (this.failures.size >= 1_000) this.failures.clear();
        this.failures.set(clientId, { outcome, until: Date.now() + 60_000 });
      }
    }
    if (outcome !== "unreachable" && outcome !== "refused") return outcome;
    // Unreachable for now (network, timeout): the copy known from the last week keeps a working app working. A
    // document that answered but was refused (withdrawn, broken) gets no grace.
    if (outcome === "unreachable" && stored && age < 7 * 24 * 3600_000) return stored;
    return null;
  }

  private readonly fetching = new Map<string, Promise<ClientRow | "unreachable" | "refused">>();
  private readonly failures = new Map<string, { outcome: "unreachable" | "refused"; until: number }>();

  /** Fetches a document and stores it. "refused" when it answered but breaks a rule, "unreachable" otherwise. */
  private async refresh(clientId: string): Promise<ClientRow | "unreachable" | "refused"> {
    let doc: ClientMetadata;
    try {
      doc = await this.metadataFetcher(clientId);
    } catch (error) {
      const reason = (error as Error).message;
      Logger.warn(`Client metadata not fetched for ${new URL(clientId).host}: ${reason}`, "OAuth");
      // The server answered and the answer was wrong: that is a refusal, not an outage.
      // A server error or "too many requests" is an outage, not an answer.
      if (/answered (5\d\d|429)/.test(reason)) return "unreachable";
      return /answered|does not match|invalid|too large|only public|JSON|non-public|not a metadata/i.test(
        reason,
      )
        ? "refused"
        : "unreachable";
    }
    if (!doc.redirectUris.every(acceptableRedirectUri)) {
      Logger.warn(
        `Client metadata refused for ${new URL(clientId).host}: redirect_uris break the rules`,
        "OAuth",
      );
      return "refused";
    }
    // The same name rules as registration. A name that breaks them is not shown at all: even the document's own
    // host could mislead (claude.ai serves content its users publish).
    const name = reservedName(doc.name, doc.redirectUris, clientId)
      ? "An unnamed app"
      : cleanName(doc.name) || "An unnamed app";
    await this.repository.saveMetadataClient(clientId, name, doc.redirectUris);
    return (await this.repository.findClient(clientId)) ?? "refused";
  }

  /** RFC 7591. The name is only ever displayed as text, on the consent page and in the connected-apps list. */
  async register(body: Record<string, unknown>) {
    const uris = body.redirect_uris;
    if (
      !Array.isArray(uris) ||
      uris.length === 0 ||
      uris.length > MAX_REDIRECT_URIS ||
      !uris.every(acceptableRedirectUri)
    ) {
      throw new OAuthError(
        "invalid_redirect_uri",
        "redirect_uris must list 1 to 5 https URLs (or http on localhost)",
      );
    }
    const method = body.token_endpoint_auth_method;
    if (method !== undefined && method !== "none") {
      throw new OAuthError(
        "invalid_client_metadata",
        "Only public clients (token_endpoint_auth_method none)",
      );
    }
    const name = cleanName(typeof body.client_name === "string" ? body.client_name : "") || "An unnamed app";
    if (mixesScripts(name)) {
      throw new OAuthError("invalid_client_metadata", "Use a single alphabet in the app name");
    }
    if (reservedName(name, uris as string[])) {
      throw new OAuthError("invalid_client_metadata", "This app name is reserved");
    }
    const clientId = newToken("nmo_client");
    await this.repository.createClient(clientId, name, uris as string[]);
    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPE,
    };
  }

  /** What the consent page shows. Null when the client or its redirect URI is unknown: nothing is shown then. */
  async describe(
    clientId: string,
    redirectUri: string,
  ): Promise<{ name: string; redirectHost: string; trust: ReturnType<typeof trustOf> } | null> {
    const client = await this.client(clientId);
    if (!client || !client.redirectUris.some((uri) => redirectMatches(uri, redirectUri))) return null;
    return {
      name: client.name,
      redirectHost: new URL(redirectUri).host,
      trust: trustOf(redirectUri, client.clientId),
    };
  }

  /** The signed-in user said yes on the consent page: a single-use code, sent back to the app's redirect URI. */
  async approve(userId: string, request: AuthorizeRequest): Promise<{ redirectTo: string }> {
    const client = await this.client(request.clientId);
    if (!client || !client.redirectUris.some((uri) => redirectMatches(uri, request.redirectUri))) {
      throw new OAuthError("invalid_request", "Unknown app or redirect address");
    }
    if (request.codeChallengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(request.codeChallenge)) {
      throw new OAuthError("invalid_request", "PKCE with S256 is required");
    }
    this.checkResource(request.resource);
    const grantId = await this.repository.grantFor(client.id, userId);
    const code = newToken("nmo_code");
    await this.repository.addToken(hash(code), grantId, "code", new Date(Date.now() + CODE_TTL_MS), {
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
    });
    return { redirectTo: this.redirect(request.redirectUri, { code, state: request.state }) };
  }

  /** Where "Deny" sends the user: the app learns the answer, and gets no code. */
  async deny(
    request: Pick<AuthorizeRequest, "clientId" | "redirectUri" | "state">,
  ): Promise<{ redirectTo: string }> {
    const client = await this.client(request.clientId);
    if (!client || !client.redirectUris.some((uri) => redirectMatches(uri, request.redirectUri))) {
      throw new OAuthError("invalid_request", "Unknown app or redirect address");
    }
    return {
      redirectTo: this.redirect(request.redirectUri, { error: "access_denied", state: request.state }),
    };
  }

  /** RFC 6749 token endpoint, form-encoded body. */
  async token(body: Record<string, unknown>): Promise<TokenResponse> {
    const field = (name: string) => (typeof body[name] === "string" ? (body[name] as string) : "");
    const clientId = field("client_id");
    switch (field("grant_type")) {
      case "authorization_code": {
        this.checkResource(field("resource") || undefined);
        const spent = await this.repository.spend(hash(field("code")), "code");
        if (spent === "replayed") throw new OAuthError("invalid_grant", "This code was already used");
        if (!spent || spent.grantRevoked || spent.expiresAt < new Date() || spent.clientId !== clientId) {
          throw new OAuthError("invalid_grant", "Unknown or expired code");
        }
        if (spent.redirectUri !== field("redirect_uri")) {
          throw new OAuthError("invalid_grant", "redirect_uri does not match the authorization request");
        }
        const verifier = field("code_verifier");
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || challenge !== spent.codeChallenge) {
          throw new OAuthError("invalid_grant", "PKCE verification failed");
        }
        return this.issue(spent.grantId);
      }
      case "refresh_token": {
        const spent = await this.repository.spend(hash(field("refresh_token")), "refresh");
        if (spent === "replayed") {
          throw new OAuthError(
            "invalid_grant",
            "This refresh token was already used: the connection was ended",
          );
        }
        if (!spent || spent.grantRevoked || spent.expiresAt < new Date() || spent.clientId !== clientId) {
          throw new OAuthError("invalid_grant", "Unknown or expired refresh token");
        }
        return this.issue(spent.grantId);
      }
      default:
        throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
    }
  }

  async revoke(token: string): Promise<void> {
    if (token) await this.repository.revokeByToken(hash(token));
  }

  /** The user and grant behind a bearer token, or null. */
  async verifyAccess(token: string): Promise<{ userId: string; grantId: string } | null> {
    if (!token.startsWith("nmo_at_")) return null;
    const found = await this.repository.findAccess(hash(token));
    if (found) await this.repository.touchGrant(found.grantId);
    return found;
  }

  connectedApps(userId: string) {
    return this.repository.connectedApps(userId);
  }

  recordActivity(grantId: string, tool: string, summary: string, path: string | null) {
    return this.repository.recordActivity(grantId, tool, summary, path);
  }

  revokeGrant(userId: string, grantId: string) {
    return this.repository.revokeGrant(userId, grantId);
  }

  private async issue(grantId: string): Promise<TokenResponse> {
    const access = newToken("nmo_at");
    const refresh = newToken("nmo_rt");
    await this.repository.addToken(
      hash(access),
      grantId,
      "access",
      new Date(Date.now() + ACCESS_TTL_S * 1000),
    );
    await this.repository.addToken(hash(refresh), grantId, "refresh", new Date(Date.now() + REFRESH_TTL_MS));
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_S,
      refresh_token: refresh,
      scope: SCOPE,
    };
  }

  /** RFC 8707: a token is only ever minted for this MCP server. */
  private checkResource(resource: string | undefined): void {
    if (resource !== undefined && resource.replace(/\/$/, "") !== this.urls.mcp) {
      throw new OAuthError("invalid_target", "Tokens are only issued for this server's MCP endpoint");
    }
  }

  private redirect(base: string, params: Record<string, string | undefined>): string {
    const url = new URL(base);
    for (const [key, value] of Object.entries(params))
      if (value !== undefined) url.searchParams.set(key, value);
    url.searchParams.set("iss", this.urls.issuer);
    return url.toString();
  }
}
