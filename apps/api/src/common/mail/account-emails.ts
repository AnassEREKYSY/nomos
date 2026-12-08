/**
 * Emails about the user's own account. In English, like the app; reminders to clients are in French.
 * Plain wording, one link, no tracking.
 */
export interface AccountEmail {
  subject: string;
  text: string;
  html: string;
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );

function render(
  greeting: string,
  lines: string[],
  link: { label: string; url: string },
  footer: string,
): Omit<AccountEmail, "subject"> {
  const text = [greeting, "", ...lines, "", `${link.label}: ${link.url}`, "", footer].join("\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#1c1c1e;line-height:1.5">
<p>${escape(greeting)}</p>${lines.map((l) => `<p>${escape(l)}</p>`).join("")}
<p><a href="${escape(link.url)}" style="display:inline-block;background:#1c1c1e;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">${escape(link.label)}</a></p>
<p style="color:#6b6b70;font-size:13px">${escape(footer)}</p></body></html>`;
  return { text, html };
}

/**
 * No name in it: the address isn't proven yet, and the name is whatever was typed at sign-up. Anyone can sign up
 * with a stranger's address, so nothing they typed may reach that stranger from Nomos's sender.
 */
export function verificationEmail(url: string): AccountEmail {
  return {
    subject: "Confirm your email for Nomos",
    ...render(
      "Hello,",
      ["Confirm this address to let Nomos send payment reminders to your clients for you."],
      { label: "Confirm my email", url },
      "The link works once, for 24 hours. If you didn't create a Nomos account, ignore this email.",
    ),
  };
}

// No account email carries the account's name: sign-up doesn't prove the address, so a name would let anyone
// put their own text in an email Nomos sends to a stranger. Every email greets with "Hello,".
export function unlockEmail(url: string, lockMinutes: number): AccountEmail {
  return {
    subject: "Your Nomos account was locked",
    ...render(
      "Hello,",
      [
        "Someone, maybe you, entered a wrong password for your account several times, so it is locked for " +
          `${lockMinutes} minutes.`,
        "If it was you, unlock it now. If it wasn't, nothing else happened: your password wasn't accepted.",
      ],
      { label: "Unlock my account", url },
      "The link works once, for 1 hour.",
    ),
  };
}

/** To the new address. No name, like the verification email: whoever typed the address hasn't proven it. */
export function emailChangeConfirmation(url: string): AccountEmail {
  return {
    subject: "Confirm your new email for Nomos",
    ...render(
      "Hello,",
      ["Someone asked to use this address for their Nomos account. If it was you, confirm it."],
      { label: "Use this email", url },
      "The link works once, for 24 hours. Until then, the account keeps its current email. If it wasn't you, ignore this email.",
    ),
  };
}

/** To the current address, when a change to another one is asked for. The link works before and after. */
export function emailChangeNotice(newEmail: string, url: string): AccountEmail {
  return {
    subject: "Your Nomos email is about to change",
    ...render(
      "Hello,",
      [
        `Someone signed in to your account asked to move it to ${newEmail}. It changes once that address confirms.`,
        "If it wasn't you, use the link below: it keeps (or brings back) this address, sets a new password and signs everyone out.",
      ],
      { label: "This wasn't me", url },
      "The link works once, for 7 days. You get this email because it is your account's current address.",
    ),
  };
}

export function passwordChangedNotice(url: string): AccountEmail {
  return {
    subject: "Your Nomos password was changed",
    ...render(
      "Hello,",
      [
        "Your password was just changed, and every other browser was signed out.",
        "If it wasn't you, set a new password with the link below. It signs out everyone, including whoever changed it.",
      ],
      { label: "Set a new password", url },
      "The link works once, for 1 hour.",
    ),
  };
}

/** From "Forgot password?". Goes to the account's own address only. */
export function passwordResetEmail(url: string): AccountEmail {
  return {
    subject: "Set a new password for Nomos",
    ...render(
      "Hello,",
      ["Someone, maybe you, asked to set a new password for your Nomos account."],
      { label: "Set a new password", url },
      "The link works once, for 1 hour. If it wasn't you, ignore this email: your password stays the same.",
    ),
  };
}
