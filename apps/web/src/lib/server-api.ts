import "server-only";
import { cookies } from "next/headers";

const API = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";

/**
 * Server-side GET to the API with the visitor's session cookie. Returns null on 401/403 so pages can redirect.
 * Never cached: the answer depends on who is asking.
 */
export async function serverGet<T>(path: string): Promise<T | null> {
  const store = await cookies();
  const response = await fetch(`${API}/api/v1${path}`, {
    headers: { cookie: store.toString() },
    cache: "no-store",
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error(`API ${path} answered ${response.status}`);
  return (await response.json()) as T;
}
