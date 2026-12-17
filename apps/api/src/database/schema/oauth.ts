import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id } from "./columns.js";
import { users } from "./identity.js";

/**
 * Apps that registered themselves to connect over MCP (Claude, another agent). Registration is open (OAuth
 * dynamic client registration): a client is only a name and its redirect URIs, and grants nothing on its own.
 */
export const oauthClients = pgTable("oauth_clients", {
  id: id(),
  /** Public: no secret. PKCE protects the code exchange instead. */
  clientId: text("client_id").notNull().unique(),
  name: text("name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One user's permission for one client, given on the consent page. Revoking it ends every token under it. */
export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: id(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("oauth_grants_user_idx").on(t.userId)],
);

/**
 * Codes and tokens under a grant. Only hashes are stored. A code and a refresh token are single use: usedAt is set
 * on use, and a second use revokes the whole grant (a stolen copy was replayed).
 */
export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => oauthGrants.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    /** For a code: what the token request must repeat. */
    redirectUri: text("redirect_uri"),
    codeChallenge: text("code_challenge"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [
    index("oauth_tokens_grant_idx").on(t.grantId),
    index("oauth_tokens_expires_idx").on(t.expiresAt),
    check("oauth_tokens_kind_ck", sql`${t.kind} IN ('code', 'access', 'refresh')`),
  ],
);

/**
 * What a connected app changed, shown to the user under "Connected AI apps". Only changes are recorded (drafts,
 * clients, products), with a short sentence and the page to open: reads are not, so the log stays readable.
 */
export const mcpActivity = pgTable(
  "mcp_activity",
  {
    id: id(),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => oauthGrants.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    summary: text("summary").notNull(),
    /** A path in the web app, e.g. /quotes/<id>. */
    path: text("path"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mcp_activity_grant_idx").on(t.grantId, t.createdAt)],
);
