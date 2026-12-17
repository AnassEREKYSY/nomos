import { describe, expect, it } from "vitest";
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
    for (const address of ["8.8.8.8", "146.59.225.42", "172.32.0.1", "2606:4700::1111"]) {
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
      fetchClientMetadata("https://evil.example/meta.json", async () => [
        { address: "169.254.169.254", family: 4 },
      ]),
    ).rejects.toThrow("non-public");
    await expect(
      fetchClientMetadata("https://evil.example/meta.json", async () => [
        { address: "8.8.8.8", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ]),
    ).rejects.toThrow("non-public");
  });
});
