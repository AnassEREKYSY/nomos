import { BadRequestException } from "@nestjs/common";
import { z } from "zod";

/**
 * Keyset cursor for document lists, newest first: the last row's creation time and id, opaque to the browser.
 * The time keeps PostgreSQL's microseconds (a JS Date would cut them to milliseconds and skip rows).
 */
const schema = z.object({ c: z.iso.datetime({ offset: true }), i: z.uuid() });

export function encodeDocCursor(row: { createdAtKey: string; id: string }): string {
  return Buffer.from(JSON.stringify({ c: row.createdAtKey, i: row.id })).toString("base64url");
}

export function decodeDocCursor(cursor: string | undefined): { c: string; i: string } | null {
  if (!cursor) return null;
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    throw new BadRequestException("This page link is not valid");
  }
}
