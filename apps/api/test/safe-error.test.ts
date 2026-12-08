import { describe, expect, it } from "vitest";
import { safeErrorText } from "../src/common/safe-error.js";

describe("safe error text", () => {
  it("keeps only the code, constraint and table of a failed query, never its parameters", () => {
    const cause = Object.assign(
      new Error('duplicate key value violates unique constraint "clients_siren_uq"'),
      {
        code: "23505",
        constraint: "clients_siren_uq",
        table: "clients",
      },
    );
    const error = Object.assign(
      new Error('Failed query: insert into "clients" ... params: Atelier Martin,compta@atelier-martin.fr'),
      { cause },
    );
    const text = safeErrorText(error);
    expect(text).toBe("database error 23505, constraint clients_siren_uq, table clients");
    expect(text).not.toMatch(/Atelier|@/);
  });

  it("keeps a query's parameters out even when the connection failed and there is no SQLSTATE", () => {
    const error = Object.assign(
      new Error('Failed query: select * from "clients" where email = $1 params: compta@atelier-martin.fr'),
      {
        name: "DrizzleQueryError",
        query: "select …",
        params: ["compta@atelier-martin.fr"],
        cause: new Error("Connection terminated unexpectedly"),
      },
    );
    expect(safeErrorText(error)).toBe("query failed (Error)");
    const reset = Object.assign(new Error("Failed query: … params: Atelier Martin"), {
      query: "select …",
      params: ["Atelier Martin"],
      cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    });
    expect(safeErrorText(reset)).toBe("query failed (ECONNRESET)");
  });

  it("masks credentials in a provider error and caps its length", () => {
    const text = safeErrorText(
      new Error(`connect failed smtp://user:secret@smtp.example.com ${"x".repeat(400)}`),
    );
    expect(text).toContain("smtp://***@smtp.example.com");
    expect(text).not.toContain("secret");
    expect(text.length).toBe(300);
  });
});
