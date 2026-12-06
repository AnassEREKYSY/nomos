import "server-only";
import { cookies } from "next/headers";

/**
 * Server-side GET to the API with the visitor's session cookie. Returns null on 401/403 so pages can redirect.
 * Never cached: the answer depends on who is asking.
 */
export async function serverGet<T>(path: string): Promise<T | null> {
  const store = await cookies();
  // Read per call, like the /api forwarding in proxy.ts: one image, configured at runtime.
  const api = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
  const response = await fetch(`${api}/api/v1${path}`, {
    headers: { cookie: store.toString() },
    cache: "no-store",
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error(`API ${path} answered ${response.status}`);
  return (await response.json()) as T;
}

/** Like serverGet, for a page about one record: undefined when it doesn't exist (or isn't this company's). */
export async function serverFind<T>(path: string): Promise<T | null | undefined> {
  try {
    return await serverGet<T>(path);
  } catch (error) {
    if (error instanceof Error && / answered 404$/.test(error.message)) return undefined;
    throw error;
  }
}
