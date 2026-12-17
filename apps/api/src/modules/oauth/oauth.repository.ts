import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { type DatabaseHandle } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { mcpActivity, oauthClients, oauthGrants, oauthTokens } from "../../database/schema/index.js";

export type TokenKind = "code" | "access" | "refresh";

export interface ClientRow {
  id: string;
  clientId: string;
  name: string;
  redirectUris: string[];
  createdAt: Date;
}

export interface TokenRow {
  grantId: string;
  userId: string;
  clientId: string;
  redirectUri: string | null;
  codeChallenge: string | null;
  expiresAt: Date;
  grantRevoked: boolean;
}

export interface AppActivity {
  id: string;
  tool: string;
  summary: string;
  path: string | null;
  at: Date;
}

export interface ConnectedApp {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  /** Set for an app disconnected in the last 30 days: still listed, so what it did stays visible. */
  revokedAt: Date | null;
  activity: AppActivity[];
}

/** Changes shown per app: the latest ones. */
const ACTIVITY_SHOWN = 10;

/** All SQL for MCP connections. Only token hashes ever reach the database. */
@Injectable()
export class OAuthRepository {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  private get db() {
    return this.database.db;
  }

  async createClient(clientId: string, name: string, redirectUris: string[]): Promise<void> {
    await this.db.insert(oauthClients).values({ clientId, name, redirectUris });
  }

  async findClient(clientId: string): Promise<ClientRow | null> {
    const [row] = await this.db
      .select({
        id: oauthClients.id,
        clientId: oauthClients.clientId,
        name: oauthClients.name,
        redirectUris: oauthClients.redirectUris,
        createdAt: oauthClients.createdAt,
      })
      .from(oauthClients)
      .where(eq(oauthClients.clientId, clientId));
    return row ?? null;
  }

  /** A metadata-document client, stored or refreshed: its row stands for the document until the next refresh. */
  async saveMetadataClient(clientId: string, name: string, redirectUris: string[]): Promise<void> {
    await this.db
      .insert(oauthClients)
      .values({ clientId, name, redirectUris })
      .onConflictDoUpdate({
        target: oauthClients.clientId,
        set: { name, redirectUris, createdAt: new Date() },
      });
  }

  /** The user's live grant for this client, or a new one: approving twice does not pile up grants. */
  async grantFor(clientRowId: string, userId: string): Promise<string> {
    const [existing] = await this.db
      .select({ id: oauthGrants.id })
      .from(oauthGrants)
      .where(
        and(
          eq(oauthGrants.clientId, clientRowId),
          eq(oauthGrants.userId, userId),
          isNull(oauthGrants.revokedAt),
        ),
      );
    if (existing) return existing.id;
    const [created] = await this.db
      .insert(oauthGrants)
      .values({ clientId: clientRowId, userId })
      .returning({ id: oauthGrants.id });
    if (!created) throw new Error("The grant was not created");
    return created.id;
  }

  async addToken(
    tokenHash: string,
    grantId: string,
    kind: TokenKind,
    expiresAt: Date,
    code?: { redirectUri: string; codeChallenge: string },
  ): Promise<void> {
    await this.db.insert(oauthTokens).values({
      tokenHash,
      grantId,
      kind,
      expiresAt,
      redirectUri: code?.redirectUri ?? null,
      codeChallenge: code?.codeChallenge ?? null,
    });
  }

  /**
   * Spends a single-use code or refresh token. Returns it when this call is the one that spent it. A token that
   * exists but was already spent revokes its grant: someone replayed a copy, so neither copy is trusted any more.
   */
  async spend(tokenHash: string, kind: "code" | "refresh"): Promise<TokenRow | "replayed" | null> {
    const [spent] = await this.db
      .update(oauthTokens)
      .set({ usedAt: new Date() })
      .where(
        and(eq(oauthTokens.tokenHash, tokenHash), eq(oauthTokens.kind, kind), isNull(oauthTokens.usedAt)),
      )
      .returning({ grantId: oauthTokens.grantId });
    if (!spent) {
      const [used] = await this.db
        .select({ grantId: oauthTokens.grantId })
        .from(oauthTokens)
        .where(and(eq(oauthTokens.tokenHash, tokenHash), eq(oauthTokens.kind, kind)));
      if (!used) return null;
      await this.revokeGrantById(used.grantId);
      return "replayed";
    }
    return this.read(tokenHash);
  }

  /** A live access token's user and grant, or null. */
  async findAccess(tokenHash: string): Promise<{ userId: string; grantId: string } | null> {
    const [row] = await this.db
      .select({ userId: oauthGrants.userId, grantId: oauthGrants.id })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .where(
        and(
          eq(oauthTokens.tokenHash, tokenHash),
          eq(oauthTokens.kind, "access"),
          gt(oauthTokens.expiresAt, new Date()),
          isNull(oauthGrants.revokedAt),
        ),
      );
    return row ?? null;
  }

  async touchGrant(grantId: string): Promise<void> {
    await this.db.update(oauthGrants).set({ lastUsedAt: new Date() }).where(eq(oauthGrants.id, grantId));
  }

  /** Revokes the grant a token belongs to, whatever the token's kind. Unknown tokens are ignored (RFC 7009). */
  async revokeByToken(tokenHash: string): Promise<void> {
    const [row] = await this.db
      .select({ grantId: oauthTokens.grantId })
      .from(oauthTokens)
      .where(eq(oauthTokens.tokenHash, tokenHash));
    if (row) await this.revokeGrantById(row.grantId);
  }

  /** Live apps, and apps disconnected in the last 30 days, each with its latest changes. */
  async connectedApps(userId: string): Promise<ConnectedApp[]> {
    const apps = await this.db
      .select({
        id: oauthGrants.id,
        name: oauthClients.name,
        createdAt: oauthGrants.createdAt,
        lastUsedAt: oauthGrants.lastUsedAt,
        revokedAt: oauthGrants.revokedAt,
      })
      .from(oauthGrants)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
      .where(
        and(
          eq(oauthGrants.userId, userId),
          or(isNull(oauthGrants.revokedAt), gt(oauthGrants.revokedAt, sql`now() - interval '30 days'`)),
        ),
      )
      .orderBy(desc(oauthGrants.createdAt));
    if (apps.length === 0) return [];
    // The latest few per app, in one query: a window over each grant's rows.
    const ranked = this.db
      .select({
        id: mcpActivity.id,
        grantId: mcpActivity.grantId,
        tool: mcpActivity.tool,
        summary: mcpActivity.summary,
        path: mcpActivity.path,
        at: mcpActivity.createdAt,
        rank: sql<number>`row_number() OVER (PARTITION BY ${mcpActivity.grantId} ORDER BY ${mcpActivity.createdAt} DESC)`.as(
          "rank",
        ),
      })
      .from(mcpActivity)
      .where(
        inArray(
          mcpActivity.grantId,
          apps.map((app) => app.id),
        ),
      )
      .as("ranked");
    const rows = await this.db
      .select()
      .from(ranked)
      .where(sql`${ranked.rank} <= ${ACTIVITY_SHOWN}`)
      .orderBy(desc(ranked.at));
    return apps.map((app) => ({
      ...app,
      activity: rows
        .filter((row) => row.grantId === app.id)
        .map(({ id, tool, summary, path, at }) => ({ id, tool, summary, path, at })),
    }));
  }

  async recordActivity(grantId: string, tool: string, summary: string, path: string | null): Promise<void> {
    await this.db.insert(mcpActivity).values({ grantId, tool, summary: summary.slice(0, 300), path });
  }

  /** Scoped to the user: someone else's grant id is simply not found. */
  async revokeGrant(userId: string, grantId: string): Promise<boolean> {
    const rows = await this.db
      .update(oauthGrants)
      .set({ revokedAt: new Date() })
      .where(and(eq(oauthGrants.id, grantId), eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)))
      .returning({ id: oauthGrants.id });
    return rows.length > 0;
  }

  private async revokeGrantById(grantId: string): Promise<void> {
    await this.db
      .update(oauthGrants)
      .set({ revokedAt: new Date() })
      .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)));
  }

  private async read(tokenHash: string): Promise<TokenRow | null> {
    const [row] = await this.db
      .select({
        grantId: oauthGrants.id,
        userId: oauthGrants.userId,
        clientId: oauthClients.clientId,
        redirectUri: oauthTokens.redirectUri,
        codeChallenge: oauthTokens.codeChallenge,
        expiresAt: oauthTokens.expiresAt,
        revokedAt: oauthGrants.revokedAt,
      })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
      .where(eq(oauthTokens.tokenHash, tokenHash));
    if (!row) return null;
    const { revokedAt, ...rest } = row;
    return { ...rest, grantRevoked: revokedAt !== null };
  }
}
