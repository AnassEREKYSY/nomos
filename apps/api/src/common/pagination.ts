import { BadRequestException } from "@nestjs/common";
import { z } from "zod";

/**
 * Keyset pagination on (name, id). Unlike OFFSET, the next page costs the same however deep the reader goes,
 * and a row added meanwhile never shifts a page. The cursor is opaque to the browser: base64url of the last row's
 * sort key.
 */
const cursorSchema = z.object({ n: z.string().max(200), i: z.uuid() });
export type NameCursor = z.infer<typeof cursorSchema>;

export function encodeCursor(row: { name: string; id: string }): string {
  return Buffer.from(JSON.stringify({ n: row.name, i: row.id }), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): NameCursor | null {
  if (!cursor) return null;
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    throw new BadRequestException("This page link is not valid");
  }
}

/** A LIKE pattern that matches `term` anywhere, with the wildcards a user may type taken literally. */
export function containsPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Fetches limit + 1 rows to know whether a next page exists, then trims. */
export function toPage<R extends { name: string; id: string }, T>(
  rows: R[],
  limit: number,
  map: (row: R) => T,
): { items: T[]; nextCursor: string | null } {
  const hasMore = rows.length > limit;
  const kept = hasMore ? rows.slice(0, limit) : rows;
  const last = kept[kept.length - 1];
  return { items: kept.map(map), nextCursor: hasMore && last ? encodeCursor(last) : null };
}
