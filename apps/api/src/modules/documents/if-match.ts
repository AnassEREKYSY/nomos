import { ConflictException } from "@nestjs/common";

/**
 * Optimistic locking for drafts. Each save bumps the draft's version; the browser sends back the version it last
 * saw as `If-Match`. If the draft changed since (another tab, a colleague), the save is refused instead of
 * silently overwriting their work. Without the header, the save goes through, as for any API client that doesn't
 * care.
 */
export function assertUnchanged(ifMatch: string | undefined, version: number): void {
  if (!ifMatch) return;
  const seen = ifMatch.replace(/^W\//, "").replace(/^"|"$/g, "");
  if (seen !== String(version)) {
    throw new ConflictException(
      "This draft was changed somewhere else since you opened it. Reload to see it.",
    );
  }
}
