import type { StructureAdvice } from "@nomos/shared";
import { formatDay } from "./documents";

export interface AdviceView {
  tone: "info" | "warn" | "danger";
  title: string;
  body: string;
  cta?: { label: string; href: string };
}

/**
 * What a piece of structure advice says. Every date and amount comes from the rules and the payments recorded:
 * the copy says it is an estimate and to check with an accountant before acting on it.
 */
export function adviceView(advice: StructureAdvice, money: (minor: number) => string): AdviceView {
  switch (advice.kind) {
    case "choose_activity":
      return {
        tone: "info",
        title: "Which ceilings apply to you?",
        body: "The ceilings depend on what you do. Tell Nomos whether you mostly sell goods or services, so it watches the right ones and tells you in time.",
        cta: { label: "Set your activity", href: "/settings/structure#activity" },
      };
    case "vat_now":
      return {
        tone: "danger",
        title: "VAT is due now",
        body: `Payments this year passed ${money(advice.amountMinor)}, the higher VAT threshold${advice.crossedOn ? `, on ${formatDay(advice.crossedOn)}` : ""}: VAT has been due since that day. Invoices from today must charge it. Nomos can't charge VAT on invoices already issued: those since that day need correcting with your accountant.`,
        cta: { label: "Charge VAT from today", href: `/settings/structure?vat=${advice.from}` },
      };
    case "vat_since_last_year":
      return {
        tone: "danger",
        title: "VAT has been due since last year",
        body: `Last year's payments passed ${money(advice.amountMinor)}, the higher VAT threshold: VAT was due from the day they crossed it. Charge VAT from today, and ask your accountant about the invoices issued since then.`,
        cta: { label: "Charge VAT from today", href: `/settings/structure?vat=${advice.from}` },
      };
    case "vat_since_january":
      return {
        tone: "danger",
        title: `VAT has been due since 1 January ${advice.year}`,
        body: `Last year's payments passed ${money(advice.amountMinor)}, so the VAT franchise ended on 1 January. Charge VAT from today, and ask your accountant about the invoices issued since January.`,
        cta: { label: "Charge VAT from today", href: `/settings/structure?vat=${advice.from}` },
      };
    case "vat_next_year":
      return {
        tone: "warn",
        title: `VAT from ${formatDay(advice.from)}`,
        body: `Payments this year passed ${money(advice.amountMinor)}. You keep the VAT franchise until 31 December; from 1 January, your invoices charge VAT. Schedule it now and Nomos switches on that day.`,
        cta: { label: "Schedule VAT", href: `/settings/structure?vat=${advice.from}` },
      };
    case "leave_regime":
      return {
        tone: "danger",
        title: `The micro regime ends on ${formatDay(advice.from)}`,
        body: `Two years in a row over the ${money(advice.amountMinor)} ceiling: from ${formatDay(advice.from)} you are taxed au réel, as an ${advice.legalFormCode.toUpperCase()}. Same business, same SIREN, same invoice numbers.`,
        cta: {
          label: `Schedule the move to ${advice.legalFormCode.toUpperCase()}`,
          href: `/settings/structure?legalForm=${advice.legalFormCode}&from=${advice.from}`,
        },
      };
    case "ceiling_first_year":
      return {
        tone: "warn",
        title: "First year over the micro ceiling",
        body: `Payments this year passed ${money(advice.amountMinor)}. You stay micro next year. If next year passes it too, the micro regime ends on ${formatDay(advice.endsOn)}.`,
        cta: {
          label: "See your options",
          href: `/settings/structure?legalForm=${advice.legalFormCode}&from=${advice.from}`,
        },
      };
    case "ceiling_last_year":
      return {
        tone: "info",
        title: "Last year passed the micro ceiling",
        body: `If this year passes ${money(advice.amountMinor)} too, the micro regime ends on ${formatDay(advice.endsOn)}.`,
        cta: { label: "See your options", href: "/settings/structure" },
      };
  }
}
