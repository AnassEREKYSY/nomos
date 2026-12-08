import type { Invoice } from "@nomos/shared";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";
import { reminderEmail } from "../src/modules/reminders/reminder-email.js";

const invoice = {
  number: "F-2026-00012",
  issueDate: "2026-12-02",
  dueDate: "2026-12-17",
  totalMinor: 120_000,
  amountDueMinor: 120_000,
  currency: "EUR",
  company: { name: "Studio <Lumen> & Co", addressLines: [], vatNumber: null, identifiers: {}, extra: [] },
  mentions: [{ key: "late_penalty", text: "Pénalités de retard : trois fois le taux d'intérêt légal." }],
} as unknown as Invoice;

describe("reminderEmail", () => {
  it("states the facts in French, with French dates and amounts", () => {
    const email = reminderEmail(invoice, "friendly", 1);
    expect(email.subject).toBe("Rappel : facture F-2026-00012 arrivée à échéance");
    expect(email.text).toContain(
      "la facture F-2026-00012 du 02/12/2026, d'un montant de 1 200,00 €, était à régler le 17/12/2026",
    );
    expect(email.text).not.toContain("Pénalités");
  });

  it("numbers the subject by what the client actually received, whatever the tone", () => {
    expect(reminderEmail(invoice, "firm", 3, 0).subject).toBe("Rappel : facture F-2026-00012 impayée");
    expect(reminderEmail(invoice, "firm", 9, 1).subject).toBe(
      "Deuxième rappel : facture F-2026-00012 impayée",
    );
    expect(reminderEmail(invoice, "friendly", 9, 2).subject).toBe("Troisième rappel : facture F-2026-00012");
  });

  it("quotes the late-payment terms the invoice printed in the firmer tones", () => {
    expect(reminderEmail(invoice, "firm", 7).text).toContain("trois fois le taux d'intérêt légal");
    const final = reminderEmail(invoice, "final", 20);
    expect(final.subject).toBe("Dernier rappel : facture F-2026-00012 impayée depuis 20 jours");
    expect(final.text).toContain("sous 8 jours");
  });

  it("says what is left on a partly paid invoice", () => {
    expect(reminderEmail({ ...invoice, amountDueMinor: 20_050 }, "friendly", 1).text).toContain(
      "Il reste 200,50 € à régler.",
    );
  });

  it("escapes the company name in the HTML version", () => {
    const { html } = reminderEmail(invoice, "friendly", 1);
    expect(html).toContain("Studio &lt;Lumen&gt; &amp; Co");
    expect(html).not.toContain("<Lumen>");
  });
});

describe("email settings", () => {
  it("needs a sender address once an SMTP provider is set", () => {
    expect(() => loadEnv({ SMTP_URL: "smtps://u:p@smtp.example.com:465" })).toThrow(/MAIL_FROM/);
    expect(
      loadEnv({ SMTP_URL: "smtps://u:p@smtp.example.com:465", MAIL_FROM: "rappels@nomos.example" }).MAIL_FROM,
    ).toBe("rappels@nomos.example");
  });
});
