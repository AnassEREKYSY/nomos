import { type ReminderSettings } from "@nomos/shared";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { invoices } from "./billing.js";
import { companies, users } from "./identity.js";

export const reminderStatus = pgEnum("reminder_status", ["sending", "sent", "failed", "not_sent"]);
export const reminderTone = pgEnum("reminder_tone", ["friendly", "firm", "final"]);

/** One row per company that has touched its settings; none means reminders are off. */
export const reminderSettings = pgTable("reminder_settings", {
  companyId: uuid("company_id")
    .primaryKey()
    .references(() => companies.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  steps: jsonb("steps").$type<ReminderSettings["steps"]>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * Every reminder Nomos tried to send. The row is written before the email goes out, and the unique index on
 * (invoice, step) means one step of one invoice is claimed once: a reminder is never sent twice, even by two
 * workers, a retry or a restart.
 */
export const reminders = pgTable(
  "reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    invoiceId: uuid("invoice_id").notNull(),
    /** Index in the company's schedule when it was sent; null for a reminder sent by hand. */
    step: integer("step"),
    tone: reminderTone("tone").notNull(),
    status: reminderStatus("status").notNull(),
    toEmail: text("to_email"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    error: text("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "reminders_invoice_fk",
      columns: [t.companyId, t.invoiceId],
      foreignColumns: [invoices.companyId, invoices.id],
    }).onDelete("restrict"),
    uniqueIndex("reminders_invoice_step_uq")
      .on(t.invoiceId, t.step)
      .where(sql`${t.step} IS NOT NULL`),
    index("reminders_company_invoice_idx").on(t.companyId, t.invoiceId, t.createdAt),
    check("reminders_step_ck", sql`${t.step} IS NULL OR ${t.step} >= 0`),
  ],
);
