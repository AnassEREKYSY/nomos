import { createTransport, type Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";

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
    // Short timeouts: the scan sends one email after another, and a stuck provider must not hold it for minutes.
    const parsed = new URL(url);
    const secure = parsed.protocol === "smtps:";
    const options: SMTPTransport.Options = {
      host: parsed.hostname,
      port: Number(parsed.port) || (secure ? 465 : 587),
      secure,
      ...(parsed.username
        ? { auth: { user: decodeURIComponent(parsed.username), pass: decodeURIComponent(parsed.password) } }
        : {}),
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 60_000,
    };
    this.transport = createTransport(options);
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
