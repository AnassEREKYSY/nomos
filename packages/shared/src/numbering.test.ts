import { describe, expect, it } from "vitest";
import { formatDocumentNumber, sequencePeriodKey } from "./numbering.js";

const march = new Date("2026-03-15T00:00:00Z");

describe("formatDocumentNumber", () => {
  it("renders year, month and padded sequence", () => {
    expect(formatDocumentNumber("F-{YYYY}-{SEQ:5}", 42, march)).toBe("F-2026-00042");
    expect(formatDocumentNumber("{YY}{MM}-{SEQ:3}", 7, march)).toBe("2603-007");
  });

  it("does not truncate sequences longer than the padding", () => {
    expect(formatDocumentNumber("F-{SEQ:2}", 1234, march)).toBe("F-1234");
  });

  it("rejects patterns without a sequence and invalid sequences", () => {
    expect(() => formatDocumentNumber("F-{YYYY}", 1, march)).toThrow(/no \{SEQ:n\}/);
    expect(() => formatDocumentNumber("F-{SEQ:5}", 0, march)).toThrow(/Invalid sequence/);
    expect(() => formatDocumentNumber("F-{SEQ:5}", 1.5, march)).toThrow(/Invalid sequence/);
  });
});

describe("sequencePeriodKey", () => {
  it("uses one bucket when numbering never resets", () => {
    expect(sequencePeriodKey("never", march)).toBe("all");
  });

  it("uses the year when numbering resets yearly", () => {
    expect(sequencePeriodKey("year", march)).toBe("2026");
  });
});
