import type { DeliveryAddress, DepositDeduction, DocumentParty, DocumentTotals } from "@nomos/shared";
import { documentTitle, formatDayFr } from "@/lib/documents";
import { formatMoney, formatRate } from "@/lib/format";
import styles from "./Documents.module.css";

export interface PaperLine {
  key: string;
  description: string;
  quantity: string;
  unit: string | null;
  unitPriceMinor: number | null;
  vatRateBp: number;
  subtotalMinor: number | null;
}

export interface PaperProps {
  kind: "quote" | "standard" | "deposit" | "credit_note";
  draft: boolean;
  number: string | null;
  issueDate: string | null;
  /** Due date of an invoice, or the end of a quote's validity. */
  untilDate: string | null;
  /** For a draft: what the dates will be if it is issued today. */
  untilHint?: string | null;
  /** Delivery or service date, printed when set and different from the issue date. */
  serviceDate?: string | null;
  creditedNumber?: string | null;
  company: DocumentParty | null;
  client: DocumentParty | null;
  lines: PaperLine[];
  totals: Pick<DocumentTotals, "vatByRate" | "subtotalMinor" | "vatMinor" | "totalMinor">;
  vatCharged: boolean;
  currency: string;
  mentions: { key: string; text: string }[];
  notes: string | null;
  terms?: string | null;
  /** Goods delivered elsewhere than the client's address. */
  deliveryAddress?: DeliveryAddress | null;
  /** The box the client signs on a quote ("Bon pour accord"). */
  acceptance?: { title: string; lines: string[] } | null;
  /** On a final invoice: the deposit invoices deducted. `totals` are then the amounts left to pay. */
  deductions?: DepositDeduction[];
}

/**
 * The document as it will print, in the language of its country (French for France), like the PDF. Reads the
 * same totals as the API: per-rate VAT is the legal amount, the line amounts are before VAT.
 */
export function DocumentPaper(props: PaperProps) {
  const money = (minor: number) => formatMoney(minor, props.currency);
  const isQuote = props.kind === "quote";
  const deductions = props.deductions ?? [];
  return (
    <div className={styles.paper} aria-label="Document preview">
      {props.draft ? (
        <div className={styles.watermark} aria-hidden="true">
          BROUILLON
        </div>
      ) : null}
      <div className={styles.paperTop}>
        <div>
          <div className={styles.paperTitle}>{documentTitle(props.kind)}</div>
          <div className={styles.paperNumber}>{props.number ?? "Numéro attribué à l'émission"}</div>
          {props.creditedNumber ? (
            <div className={styles.paperNumber}>Avoir sur la facture {props.creditedNumber}</div>
          ) : null}
        </div>
        <div className={styles.paperDates}>
          <div>Date d'émission : {props.issueDate ? formatDayFr(props.issueDate) : "à l'émission"}</div>
          {props.serviceDate && props.serviceDate !== props.issueDate ? (
            <div>
              {props.kind === "deposit" ? "Date de versement de l'acompte" : "Date de la prestation"} :{" "}
              {formatDayFr(props.serviceDate)}
            </div>
          ) : null}
          {props.kind === "credit_note" ? null : (
            <div>
              {isQuote ? "Valable jusqu'au" : "Échéance"} :{" "}
              {props.untilDate ? formatDayFr(props.untilDate) : (props.untilHint ?? "—")}
            </div>
          )}
        </div>
      </div>

      <div className={styles.parties}>
        <Party label="Émetteur" party={props.company} />
        <Party label={isQuote ? "Destinataire" : "Facturé à"} party={props.client} />
      </div>
      {props.deliveryAddress && props.deliveryAddress.addressLine1 ? (
        <div className={styles.delivery}>
          <div className={styles.partyLabel}>Adresse de livraison</div>
          <div>{props.deliveryAddress.addressLine1}</div>
          <div>
            {props.deliveryAddress.postalCode} {props.deliveryAddress.city}
          </div>
          {props.deliveryAddress.countryCode !== "FR" ? <div>{props.deliveryAddress.countryCode}</div> : null}
        </div>
      ) : null}

      <table className={styles.paperTable}>
        <thead>
          <tr>
            <th>Désignation</th>
            <th className={styles.r}>Qté</th>
            <th className={styles.r}>{props.vatCharged ? "P.U. HT" : "P.U."}</th>
            {props.vatCharged ? <th className={styles.r}>TVA</th> : null}
            <th className={styles.r}>{props.vatCharged ? "Montant HT" : "Montant"}</th>
          </tr>
        </thead>
        <tbody>
          {props.lines.length === 0 ? (
            <tr>
              <td colSpan={props.vatCharged ? 5 : 4} className={styles.placeholder}>
                Les lignes apparaîtront ici
              </td>
            </tr>
          ) : (
            props.lines.map((line) => (
              <tr key={line.key}>
                <td>{line.description || <span className={styles.placeholder}>Sans désignation</span>}</td>
                <td className={styles.r}>
                  {line.quantity}
                  {line.unit ? ` ${line.unit}` : ""}
                </td>
                <td className={styles.r}>
                  {line.unitPriceMinor === null ? "—" : money(line.unitPriceMinor)}
                </td>
                {props.vatCharged ? <td className={styles.r}>{formatRate(line.vatRateBp)}</td> : null}
                <td className={styles.r}>{line.subtotalMinor === null ? "—" : money(line.subtotalMinor)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>

      <div className={styles.totals}>
        {deductions.length > 0 ? (
          <>
            <div className={styles.totalRow}>
              <span>Total des lignes{props.vatCharged ? " HT" : ""}</span>
              <span>
                {money(props.totals.subtotalMinor + deductions.reduce((s, d) => s + d.subtotalMinor, 0))}
              </span>
            </div>
            {deductions.map((d) => (
              <div key={d.invoiceId} className={styles.totalRow}>
                <span>
                  Acompte {d.number} du {formatDayFr(d.issueDate)}
                </span>
                <span>{money(-d.subtotalMinor)}</span>
              </div>
            ))}
          </>
        ) : null}
        <div className={styles.totalRow}>
          <span>
            {deductions.length > 0 ? "Reste à facturer" : "Total"}
            {props.vatCharged ? " HT" : ""}
          </span>
          <span>{money(props.totals.subtotalMinor)}</span>
        </div>
        {props.vatCharged
          ? props.totals.vatByRate.map((rate) => (
              <div key={rate.rateBp} className={styles.totalRow}>
                <span>TVA {formatRate(rate.rateBp)}</span>
                <span>{money(rate.vatMinor)}</span>
              </div>
            ))
          : null}
        <div className={`${styles.totalRow} ${styles.grand}`}>
          <span>{props.vatCharged ? "Total TTC" : "Total"}</span>
          <span>{money(props.totals.totalMinor)}</span>
        </div>
      </div>

      {props.notes ? <div className={styles.paperNotes}>{props.notes}</div> : null}
      {props.terms ? <div className={styles.paperNotes}>{props.terms}</div> : null}
      {props.acceptance ? (
        <div className={styles.acceptance}>
          <div className={styles.acceptanceTitle}>{props.acceptance.title}</div>
          {props.acceptance.lines.map((line) => (
            <div key={line} className={styles.acceptanceLine}>
              {line}
            </div>
          ))}
        </div>
      ) : null}
      {props.mentions.length > 0 ? (
        <div className={styles.mentions}>
          {props.mentions.map((mention) => (
            <span key={mention.key}>{mention.text}</span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Party({ label, party }: { label: string; party: DocumentParty | null }) {
  return (
    <div>
      <div className={styles.partyLabel}>{label}</div>
      {party ? (
        <>
          <div className={styles.partyName}>{party.name}</div>
          {party.addressLines.map((line) => (
            <div key={line}>{line}</div>
          ))}
          {party.extra.map((line) => (
            <div key={line} className={styles.partyExtra}>
              {line}
            </div>
          ))}
        </>
      ) : (
        <div className={styles.placeholder}>—</div>
      )}
    </div>
  );
}
