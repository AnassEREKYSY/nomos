import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  fetchClientMetadata,
  isMetadataUrl,
  isPrivateAddress,
} from "../src/modules/oauth/client-metadata.js";

describe("client metadata documents", () => {
  it("knows which addresses are not public", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
    ]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    expect(isPrivateAddress("64:ff9b::a00:1")).toBe(true);
    expect(isPrivateAddress("2002:a00:1::1")).toBe(true);
    for (const address of ["8.8.8.8", "146.59.225.42", "172.32.0.1", "2606:4700::1111", "192.0.43.10"]) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it("only takes https URLs with a path, a host name and the default port", () => {
    expect(isMetadataUrl("https://claude.ai/oauth/client-metadata.json")).toBe(true);
    for (const id of [
      "nmo_client_abc",
      "http://claude.ai/meta.json",
      "https://claude.ai/",
      "https://claude.ai:8443/meta.json",
      "https://127.0.0.1/meta.json",
      "https://[::1]/meta.json",
      "https://user:pw@claude.ai/meta.json",
      "https://claude.ai/meta.json#x",
    ]) {
      expect(isMetadataUrl(id), id).toBe(false);
    }
  });

  it("never connects when the host resolves to a private address, even once among public ones", async () => {
    await expect(
      fetchClientMetadata("https://evil.example/meta.json", {
        resolve: async () => [{ address: "169.254.169.254", family: 4 }],
      }),
    ).rejects.toThrow("non-public");
    await expect(
      fetchClientMetadata("https://evil.example/meta.json", {
        resolve: async () => [
          { address: "8.8.8.8", family: 4 },
          { address: "10.0.0.5", family: 4 },
        ],
      }),
    ).rejects.toThrow("non-public");
  });
});

/**
 * The real connection path (Node's https client, the pinned lookup, certificates, limits) against a local TLS
 * server. Only the address check and the trust store are swapped, since the server is local and self-signed.
 */
describe("client metadata documents over a real connection", () => {
  const ID = "https://meta.test/oauth/client.json";
  let server: Server;
  let port: number;
  let cert: Buffer;
  let handler: (path: string, res: import("node:http").ServerResponse) => void = () => undefined;

  beforeAll(async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cimd-"));
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=meta.test",
        "-addext",
        "subjectAltName=DNS:meta.test",
        "-keyout",
        path.join(dir, "key.pem"),
        "-out",
        path.join(dir, "cert.pem"),
      ],
      { stdio: "ignore" },
    );
    cert = readFileSync(path.join(dir, "cert.pem"));
    server = createServer({ key: readFileSync(path.join(dir, "key.pem")), cert }, (req, res) =>
      handler(req.url ?? "", res),
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const fetchLocal = (deadlineMs?: number) =>
    fetchClientMetadata(ID, {
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      allowAddress: () => true,
      ca: cert,
      port,
      deadlineMs,
    });

  it("reads a valid document", async () => {
    handler = (_path, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ client_id: ID, client_name: "Local app", redirect_uris: ["http://localhost:9/cb"] }),
      );
    };
    await expect(fetchLocal()).resolves.toEqual({
      clientId: ID,
      name: "Local app",
      redirectUris: ["http://localhost:9/cb"],
    });
  });

  it("refuses a document for another client_id, a redirect, and anything too large", async () => {
    handler = (_path, res) => {
      res.writeHead(200);
      res.end(JSON.stringify({ client_id: "https://other.test/x", redirect_uris: ["https://x.test/cb"] }));
    };
    await expect(fetchLocal()).rejects.toThrow("does not match");
    handler = (_path, res) => {
      res.writeHead(302, { location: "https://meta.test/elsewhere" });
      res.end();
    };
    await expect(fetchLocal()).rejects.toThrow("answered 302");
    handler = (_path, res) => {
      res.writeHead(200);
      res.end("x".repeat(20_000));
    };
    await expect(fetchLocal()).rejects.toThrow("too large");
  });

  it("gives up at the deadline, even when the server keeps sending a byte at a time", async () => {
    handler = (_path, res) => {
      res.writeHead(200);
      const drip = setInterval(() => res.write(" "), 100);
      res.on("close", () => clearInterval(drip));
    };
    const started = Date.now();
    await expect(fetchLocal(800)).rejects.toThrow("timed out");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("checks the certificate against the URL's host", async () => {
    handler = (_path, res) => {
      res.writeHead(200);
      res.end("{}");
    };
    await expect(
      fetchClientMetadata("https://not-meta.test/oauth/client.json", {
        resolve: async () => [{ address: "127.0.0.1", family: 4 }],
        allowAddress: () => true,
        ca: cert,
        port,
      }),
    ).rejects.toThrow(/altnames|certificate|Hostname/i);
  });
});
