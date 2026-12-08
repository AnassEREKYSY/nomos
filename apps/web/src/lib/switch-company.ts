/**
 * Looks at another company of the user. The cookie only says which company to show: the API checks membership on
 * every call. A full navigation, so nothing of the previous company stays in the router's memory.
 */
export function switchCompany(id: string, to = "/home"): void {
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `nomos_company=${encodeURIComponent(id)}; path=/; max-age=31536000; samesite=lax${secure}`;
  window.location.assign(to);
}
