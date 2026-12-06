import type { DocumentSummary } from "@nomos/shared";

/** "2026-12-07" → "7 Dec 2026". Parsed as a calendar day, so no time zone can shift it. */
export function formatDay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** "2026-12-07" → "07/12/2026", as printed on a French document (and on its PDF). */
export function formatDayFr(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/** Whole days from `from` to `to`, both "YYYY-MM-DD". */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export type Tone = "neutral" | "accent" | "warn" | "danger" | "success" | "muted";

/** The words and colour of a document's status, as shown next to a dot. */
export function statusOf(
  doc: Pick<DocumentSummary, "kind" | "status" | "overdue" | "dueDate">,
  today: string,
) {
  if (doc.kind === "quote") {
    const quote: Record<string, [string, Tone]> = {
      draft: ["Draft", "muted"],
      sent: ["Sent", "accent"],
      accepted: ["Accepted", "success"],
      refused: ["Refused", "danger"],
      expired: ["Expired", "muted"],
    };
    const [label, tone] = quote[doc.status] ?? [doc.status, "neutral"];
    return { label, tone };
  }
  if (doc.status === "draft") return { label: "Draft", tone: "muted" as Tone };
  if (doc.kind === "credit_note") return { label: "Credit note", tone: "neutral" as Tone };
  if (doc.status === "paid") return { label: "Paid", tone: "success" as Tone };
  if (doc.status === "cancelled") return { label: "Cancelled", tone: "muted" as Tone };
  if (doc.overdue && doc.dueDate) {
    const late = daysBetween(doc.dueDate, today);
    return { label: `Overdue · ${late} day${late === 1 ? "" : "s"}`, tone: "danger" as Tone };
  }
  if (doc.dueDate) {
    const left = daysBetween(today, doc.dueDate);
    if (left === 0) return { label: "Due today", tone: "warn" as Tone };
    if (left <= 7) return { label: `Due in ${left} day${left === 1 ? "" : "s"}`, tone: "warn" as Tone };
  }
  return { label: doc.status === "partially_paid" ? "Partly paid" : "Issued", tone: "neutral" as Tone };
}

/** The French document title, as printed (the document follows the law of its country). */
export function documentTitle(kind: "quote" | "standard" | "deposit" | "credit_note"): string {
  return { quote: "Devis", standard: "Facture", deposit: "Facture d'acompte", credit_note: "Avoir" }[kind];
}
