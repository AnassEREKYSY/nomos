import { describe, expect, it } from "vitest";
import { amountDue, settledStatus } from "../src/modules/documents/settle.js";

/** The moves the database guard (invoices_guard, migration 0008) allows once an invoice is issued. */
const GUARD: Record<string, string[]> = {
  issued: ["partially_paid", "paid", "cancelled"],
  partially_paid: ["issued", "paid", "cancelled"],
  paid: ["partially_paid", "issued", "cancelled"],
  cancelled: [],
};

describe("settledStatus", () => {
  it.each([
    ["issued", 1000, 0, 0, "issued"],
    ["issued", 1000, 0, 400, "partially_paid"],
    ["partially_paid", 1000, 0, 1000, "paid"],
    ["paid", 1000, 0, 400, "partially_paid"],
    ["paid", 1000, 0, 0, "issued"],
    ["partially_paid", 1000, 600, 400, "paid"],
    ["issued", 1000, 1000, 0, "cancelled"],
    ["paid", 1000, 1000, 1000, "paid"],
    ["paid", 1000, 1000, 0, "cancelled"],
    ["cancelled", 1000, 1000, 0, "cancelled"],
    ["draft", 1000, 0, 0, "draft"],
  ] as const)("%s, total %i, credited %i, paid %i → %s", (current, total, credited, paid, expected) => {
    expect(settledStatus(current, total, credited, paid)).toBe(expected);
  });

  it("never asks for a move the database guard refuses", () => {
    const amounts = [0, 1, 500, 999, 1000];
    for (const current of Object.keys(GUARD)) {
      for (const credited of amounts) {
        for (const paid of amounts) {
          const next = settledStatus(current as never, 1000, credited, paid);
          if (next !== current)
            expect(GUARD[current], `${current} → ${next} (${credited}/${paid})`).toContain(next);
        }
      }
    }
  });
});

describe("amountDue", () => {
  it("is the total less credit notes and payments, never below zero", () => {
    expect(amountDue(1000, 200, 300)).toBe(500);
    expect(amountDue(1000, 600, 1000)).toBe(0);
  });
});
