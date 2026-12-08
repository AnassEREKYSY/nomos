import { ConflictException } from "@nestjs/common";

/**
 * Optimistic locking for drafts. The browser sends back the `updatedAt` it last saw as `If-Match`; if the draft
 * changed since (another tab, a colleague), the save is refused instead of silently overwriting their work.
 * Without the header, the save goes through, as for any API client that doesn't care.
 */
export function assertUnchanged(ifMatch: string | undefined, updatedAt: Date): void {
  if (!ifMatch) return;
  const seen = ifMatch.replace(/^W\//, "").replace(/^"|"$/g, "");
  if (seen !== updatedAt.toISOString()) {
    throw new ConflictException(
      "This draft was changed somewhere else since you opened it. Reload to see it.",
    );
  }
}
