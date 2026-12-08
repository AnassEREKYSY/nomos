// A gentle check of the live site, from GitHub (manual run only: Actions › "Live check" › Run workflow).
//   k6 run -e BASE=https://nomos.anasserekysy.com load/live.js
// Read-only and public: the sign-in page, the health endpoint and the page's own script. No account, no data
// written. 10 people at most, each pausing a second between pages: the server is shared with other apps, so this
// measures what a visitor feels without loading it.
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE;

export const options = {
  scenarios: {
    visitors: {
      executor: "ramping-vus",
      stages: [
        { duration: "15s", target: 10 },
        { duration: "45s", target: 10 },
        { duration: "10s", target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{kind:page}": ["p(95)<1200"],
    "http_req_duration{kind:api}": ["p(95)<500"],
    "http_req_duration{kind:asset}": ["p(95)<800"],
  },
};

export function setup() {
  // One script the sign-in page loads: what a first visit downloads after the HTML.
  const page = http.get(`${BASE}/sign-in`);
  const script = /src="(\/_next\/static\/chunks\/[^"]+\.js)"/.exec(page.body)?.[1] ?? null;
  return { script };
}

export default function ({ script }) {
  const page = http.get(`${BASE}/sign-in`, { tags: { kind: "page" } });
  check(page, { "sign-in page": (r) => r.status === 200 });
  const health = http.get(`${BASE}/api/v1/health`, { tags: { kind: "api" } });
  check(health, { health: (r) => r.status === 200 });
  if (script) {
    const asset = http.get(`${BASE}${script}`, { tags: { kind: "asset" } });
    check(asset, { asset: (r) => r.status === 200 });
  }
  sleep(1);
}
