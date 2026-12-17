/**
 * Where sign-in may send someone back: only the consent page of an app that is connecting. Anything else falls
 * back to the usual page, so a crafted ?next= can never send a person off-site or to an arbitrary page.
 */
export function safeOAuthReturn(next: string | undefined | null): string | null {
  return next && /^\/oauth\/authorize\?[^\\]*$/.test(next) && !next.startsWith("//") ? next : null;
}
