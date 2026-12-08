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

export const updateProfileSchema = z.object({
  fullName: z.string().trim().min(1, "Enter your name").max(120),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/** The current password is asked again for anything that could take the account away from its owner. */
export const changeEmailSchema = z.object({
  email: emailSchema,
  currentPassword: z.string().min(1, "Enter your current password").max(128),
});
export type ChangeEmailInput = z.infer<typeof changeEmailSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Enter your current password").max(128),
    newPassword: passwordSchema,
  })
  .refine((value) => value.newPassword !== value.currentPassword, {
    message: "Choose a password different from the current one",
    path: ["newPassword"],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/** One signed-in browser or device, as the profile page lists them. */
export interface SessionInfo {
  /** A short public id: never the token, never its full hash. */
  id: string;
  current: boolean;
  device: string;
  ipAddress: string | null;
  createdAt: string;
  lastSeenAt: string;
}

/**
 * "Chrome on Windows" from a user agent, for people to recognise their own devices. Not for any decision: user
 * agents are whatever the browser says.
 */
export function describeUserAgent(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";
  const ua = userAgent;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : null;
  const os = /iPhone|iPad|iPod/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X|Macintosh/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "Unknown device";
}

export const forgotPasswordSchema = z.object({ email: emailSchema });
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = emailTokenSchema.extend({ newPassword: passwordSchema });
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
