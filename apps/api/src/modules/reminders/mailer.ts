import { createTransport, type Transporter } from "nodemailer";

export interface OutgoingEmail {
  to: string;
  /** Display name for the sender; the address itself is always MAIL_FROM. */
  fromName: string;
  replyTo: string | null;
  subject: string;
  text: string;
  html: string;
  attachments: { filename: string; content: Buffer; contentType: string }[];
}

/** Sends email. Swapped for a recording one in tests. */
export abstract class Mailer {
  /** False when no provider is set up: nothing is sent, and callers say so instead of pretending. */
  abstract readonly ready: boolean;
  abstract send(email: OutgoingEmail): Promise<void>;
}

export const MAILER = Symbol("MAILER");

/** SMTP, through any provider (Brevo, Mailjet, a mailbox's own SMTP...). */
export class SmtpMailer extends Mailer {
  readonly ready = true;
  private readonly transport: Transporter;

  constructor(
    url: string,
    private readonly fromAddress: string,
  ) {
    super();
    this.transport = createTransport(url);
  }

  async send(email: OutgoingEmail): Promise<void> {
    await this.transport.sendMail({
      from: { name: email.fromName, address: this.fromAddress },
      to: email.to,
      replyTo: email.replyTo ?? undefined,
      subject: email.subject,
      text: email.text,
      html: email.html,
      attachments: email.attachments,
    });
  }
}

/** No provider configured: never sends, and says so. */
export class NoMailer extends Mailer {
  readonly ready = false;
  send(): Promise<void> {
    return Promise.reject(new Error("Email sending isn't set up yet"));
  }
}
