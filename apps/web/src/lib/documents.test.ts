import { describe, expect, it } from "vitest";
import { daysBetween, formatDay, formatDayFr, statusOf } from "./documents";

const invoice = { kind: "standard" as const, status: "issued", overdue: false, dueDate: "2027-01-06" };

describe("document helpers", () => {
  it("formats a calendar day without any time zone shift", () => {
    expect(formatDay("2026-12-07")).toBe("7 Dec 2026");
    expect(formatDay("2027-01-01")).toBe("1 Jan 2027");
    expect(formatDay(null)).toBe("—");
  });

  it("counts days between two dates", () => {
    expect(daysBetween("2026-12-31", "2027-01-06")).toBe(6);
    expect(daysBetween("2026-12-07", "2026-12-07")).toBe(0);
  });

  it("names a status from the due date", () => {
    expect(statusOf(invoice, "2026-12-07")).toEqual({ label: "Issued", tone: "neutral" });
    expect(statusOf(invoice, "2027-01-03")).toEqual({ label: "Due in 3 days", tone: "warn" });
    expect(statusOf(invoice, "2027-01-06")).toEqual({ label: "Due today", tone: "warn" });
    expect(statusOf({ ...invoice, overdue: true }, "2027-01-18")).toEqual({
      label: "Overdue · 12 days",
      tone: "danger",
    });
    expect(statusOf({ ...invoice, status: "draft" }, "2026-12-07").label).toBe("Draft");
    expect(
      statusOf({ kind: "quote", status: "accepted", overdue: false, dueDate: null }, "2026-12-07").label,
    ).toBe("Accepted");
  });
});

describe("formatDayFr", () => {
  it("prints the French way, from the calendar day", () => {
    expect(formatDayFr("2027-01-05")).toBe("05/01/2027");
    expect(formatDayFr(null)).toBe("—");
  });
});
