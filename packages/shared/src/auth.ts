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
}
