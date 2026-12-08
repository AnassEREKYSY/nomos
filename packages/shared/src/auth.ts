import { z } from "zod";

/** Emails are compared case-insensitively and stored trimmed and lower-cased. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: "Enter a valid email address" }));

/**
 * Length is what makes a password strong. 12 characters minimum, no composition rules
 * (NIST SP 800-63B). The upper bound keeps hashing cost predictable.
 */
export const passwordSchema = z
  .string()
  .min(12, "Use at least 12 characters")
  .max(128, "Use at most 128 characters");

export const signUpSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  fullName: z.string().trim().min(1, "Enter your name").max(120),
});

export const signInSchema = z.object({
  email: emailSchema,
  // No policy on sign-in: an old password that predates a policy change must still be checked.
  password: z.string().min(1).max(128),
});

export type SignUpInput = z.infer<typeof signUpSchema>;
export type SignInInput = z.infer<typeof signInSchema>;

export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  /** Set once the user clicked the link sent to their address. Needed before Nomos emails anyone for them. */
  emailVerified: boolean;
}

/** What GET /auth/me answers: the user, and whether this server can send email at all. */
export interface Me {
  user: SessionUser;
  emailEnabled: boolean;
}

/** A single-use link's token, as it arrives from the email. */
export const emailTokenSchema = z.object({
  token: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{43}$/, "This link isn't valid"),
});
export type EmailTokenInput = z.infer<typeof emailTokenSchema>;
