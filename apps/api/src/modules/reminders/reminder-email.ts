import type { Invoice, ReminderTone } from "@nomos/shared";

export interface ReminderEmail {
  subject: string;
  text: string;
  html: string;
}

const money = (minor: number, currency: string) =>
  new Intl.NumberFormat("fr-FR", { style: "currency", currency })
    .format(minor / 100)
    .replace(/[\u202f\u00a0]/g, " ");
const day = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "—");

/**
 * The reminder as the client reads it, in the language of the company's country (French for France). Written for
 * a person: no marketing, the facts first, the invoice attached. The firmer tones add the late-payment terms the
 * invoice printed (for a business client), word for word.
 */
const ORDINALS = ["", "Deuxième", "Troisième", "Quatrième", "Cinquième"];

/**
 * @param sentBefore reminders already sent for this invoice: the subject counts what the client actually received,
 * whatever the tone ("Deuxième rappel" only if one went out before).
 */
export function reminderEmail(
  invoice: Invoice,
  tone: ReminderTone,
  daysLate: number,
  sentBefore = 0,
): ReminderEmail {
  const number = invoice.number ?? "";
  const company = invoice.company?.name ?? "";
  const owed = money(invoice.amountDueMinor, invoice.currency);
  const total = money(invoice.totalMinor, invoice.currency);
  const partly = invoice.amountDueMinor < invoice.totalMinor;
  const facts = `la facture ${number} du ${day(invoice.issueDate)}, d'un montant de ${total}, était à régler le ${day(invoice.dueDate)}`;
  const latePenalty = invoice.mentions.find((m) => m.key === "late_penalty")?.text;

  const nth = ORDINALS[sentBefore] ?? `${sentBefore + 1}e`;
  const subjects: Record<ReminderTone, string> = {
    friendly:
      sentBefore === 0
        ? `Rappel : facture ${number} arrivée à échéance`
        : `${nth} rappel : facture ${number}`,
    firm:
      sentBefore === 0 ? `Rappel : facture ${number} impayée` : `${nth} rappel : facture ${number} impayée`,
    final: `Dernier rappel : facture ${number} impayée depuis ${daysLate} jours`,
  };
  const bodies: Record<ReminderTone, string[]> = {
    friendly: [
      `Sauf erreur de notre part, ${facts}.`,
      partly ? `Il reste ${owed} à régler.` : `Nous n'avons pas encore reçu son règlement.`,
      "Vous la trouverez en pièce jointe. Si le paiement est déjà parti, merci de ne pas tenir compte de ce message.",
    ],
    firm: [
      `Nous revenons vers vous au sujet de la facture ${number} : elle était à régler le ${day(invoice.dueDate)} et reste impayée à ce jour, ${daysLate} jours après son échéance.`,
      `Montant restant dû : ${owed}. Merci de procéder au règlement dans les meilleurs délais.`,
      ...(latePenalty ? [`Pour rappel, conditions figurant sur la facture : ${latePenalty}`] : []),
    ],
    final: [
      `Malgré nos précédents rappels, la facture ${number} du ${day(invoice.issueDate)} reste impayée, ${daysLate} jours après son échéance du ${day(invoice.dueDate)}.`,
      `Montant restant dû : ${owed}. Nous vous remercions de régler cette somme sous 8 jours.`,
      ...(latePenalty ? [`Conditions figurant sur la facture : ${latePenalty}`] : []),
      "Si un échange permet de trouver une solution, répondez simplement à ce message.",
    ],
  };

  const paragraphs = ["Bonjour,", ...bodies[tone], "Cordialement,", company];
  return {
    subject: subjects[tone],
    text: paragraphs.join("\n\n"),
    html: `<!doctype html><html lang="fr"><body style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1c1c1e">${paragraphs
      .map((p) => `<p>${escapeHtml(p)}</p>`)
      .join("")}</body></html>`,
  };
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
}
