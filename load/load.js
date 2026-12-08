// Load test with k6 (https://k6.io): many people using Nomos at once, reading what they read most.
//   k6 run -e API=http://127.0.0.1:4100 -e WEB=http://127.0.0.1:3100 -e SESSION='<json from smoke.mjs>' load/load.js
// One account, as the reads are what scale: sign-in and sign-up are rate-limited on purpose and measured apart.
// Each virtual user opens a screen (five requests at once, like the browser), reads for about a second, repeats:
// 50 of them is 50 people working at the same moment.
import http from "k6/http";
import { check, sleep } from "k6";

const API = __ENV.API;
const WEB = __ENV.WEB;
const session = JSON.parse(__ENV.SESSION);
const headers = { cookie: session.cookie };

export const options = {
  scenarios: {
    ramp: {
      executor: "ramping-vus",
      stages: [
        { duration: "20s", target: 25 },
        { duration: "40s", target: 50 },
        { duration: "20s", target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{kind:api}": ["p(95)<300"],
    "http_req_duration{kind:page}": ["p(95)<800"],
  },
};

const c = session.companyId;
export default function () {
  const responses = http.batch([
    ["GET", `${API}/api/v1/companies/${c}/overview`, null, { headers, tags: { kind: "api" } }],
    ["GET", `${API}/api/v1/companies/${c}/invoices`, null, { headers, tags: { kind: "api" } }],
    ["GET", `${API}/api/v1/companies/${c}/clients`, null, { headers, tags: { kind: "api" } }],
    [
      "GET",
      `${API}/api/v1/companies/${c}/invoices/${session.invoiceId}`,
      null,
      { headers, tags: { kind: "api" } },
    ],
    ["GET", `${WEB}/home`, null, { headers, tags: { kind: "page" } }],
  ]);
  for (const res of responses) {
    if (!check(res, { "status 200": (r) => r.status === 200 }) && failuresShown < 5) {
      failuresShown += 1;
      console.warn(
        `${res.status} ${res.request.method} ${res.url.replace(c, "<company>")} ${String(res.body).slice(0, 120)}`,
      );
    }
  }
  sleep(0.5 + Math.random());
}

let failuresShown = 0;
