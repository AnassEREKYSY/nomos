import "reflect-metadata";
import { type NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.factory.js";

/**
 * Which client address the rate limits see. In production Nginx sits in front of the API and sets X-Forwarded-For;
 * the API must believe that header from Nginx only, never from anyone else. Sign-up allows 5 attempts a minute per
 * address, and the limit runs before validation, so empty bodies are enough to reach it: no database needed.
 */
describe("trusted proxy and rate limits", () => {
  let app: NestFastifyApplication | undefined;
  const ORIGIN = "http://localhost:3000";

  afterEach(async () => {
    await app?.close();
    app = undefined;
    delete process.env.TRUST_PROXY;
  });

  async function start(trustProxy?: string) {
    if (trustProxy) process.env.TRUST_PROXY = trustProxy;
    process.env.WEB_ORIGIN = ORIGIN;
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  }

  /** Six sign-up attempts from one socket, each claiming another client address. Returns the status codes. */
  async function sixAttempts(
    server: NestFastifyApplication,
    socket: string,
    forwarded: (i: number) => string,
  ) {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await server.inject({
        method: "POST",
        url: "/api/v1/auth/sign-up",
        remoteAddress: socket,
        headers: { origin: ORIGIN, "x-forwarded-for": forwarded(i) },
        payload: {},
      });
      codes.push(res.statusCode);
    }
    return codes;
  }

  it("ignores X-Forwarded-For when no proxy is trusted: one socket is one visitor", async () => {
    const server = await start();
    const codes = await sixAttempts(server, "203.0.113.10", (i) => `198.51.100.${i}`);
    expect(codes.at(-1)).toBe(429);
  });

  it("ignores X-Forwarded-For from a socket that is not the trusted proxy", async () => {
    const server = await start("10.0.0.2");
    const codes = await sixAttempts(server, "203.0.113.11", (i) => `198.51.100.${i}`);
    expect(codes.at(-1)).toBe(429);
  });

  it("believes the trusted proxy, and takes the address it added, not one the client wrote before it", async () => {
    const server = await start("10.0.0.2");
    // Each request is a different real client behind the proxy: none is limited.
    const distinct = await sixAttempts(server, "10.0.0.2", (i) => `198.51.100.${20 + i}`);
    expect(distinct).not.toContain(429);
    // One real client forging a new address on every request: the proxy appends the real one, which stays the same.
    const forged = await sixAttempts(server, "10.0.0.2", (i) => `192.0.2.${i}, 198.51.100.99`);
    expect(forged.at(-1)).toBe(429);
  });
});
