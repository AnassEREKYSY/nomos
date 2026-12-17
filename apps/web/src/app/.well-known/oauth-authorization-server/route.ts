import { wellKnown } from "@/lib/well-known";

export const dynamic = "force-dynamic";

export function GET(): Promise<Response> {
  return wellKnown("oauth-authorization-server");
}
