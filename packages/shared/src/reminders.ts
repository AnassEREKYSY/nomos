import { z } from "zod";

export const reminderTones = ["friendly", "firm", "final"] as const;
export type ReminderTone = (typeof reminderTones)[number];

/** Days after the due date, and how the email reads. */
export const reminderStepSchema = z.object({
  afterDays: z.number().int().min(1, "At least 1 day after the due date").max(90, "At most 90 days"),
  tone: z.enum(reminderTones),
});

/**
 * When Nomos chases unpaid invoices for a company. Off until the company turns it on: emails go to its clients
 * in its name, so it must choose to.
 */
export const reminderSettingsSchema = z.object({
  enabled: z.boolean(),
  steps: z
    .array(reminderStepSchema)
    .min(1, "Keep at least one reminder")
    .max(4, "At most 4 reminders")
    .refine(
      (steps) =>
        steps.every(
          (step, i) => i === 0 || step.afterDays > (steps[i - 1] as { afterDays: number }).afterDays,
        ),
      "Each reminder must come later than the one before",
    ),
});
export type ReminderSettings = z.infer<typeof reminderSettingsSchema>;

export const DEFAULT_REMINDER_STEPS: ReminderSettings["steps"] = [
  { afterDays: 1, tone: "friendly" },
  { afterDays: 7, tone: "firm" },
  { afterDays: 15, tone: "final" },
];

/**
 * What happened to one reminder.
 * - sent: the email provider accepted it.
 * - failed: the provider refused it, or sending was interrupted; never retried on its own, to never send twice.
 * - not_sent: email sending isn't set up, or the client has no email address.
 */
export type ReminderStatus = "sending" | "sent" | "failed" | "not_sent";

export interface Reminder {
  id: string;
  /** Index of the step in the company's schedule; null for one sent by hand. */
  step: number | null;
  tone: ReminderTone;
  status: ReminderStatus;
  toEmail: string | null;
  subject: string;
  error: string | null;
  sentAt: string | null;
  createdAt: string;
}
