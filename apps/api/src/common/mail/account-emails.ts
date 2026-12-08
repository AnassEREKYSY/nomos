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

export function unlockEmail(fullName: string, url: string, lockMinutes: number): AccountEmail {
  return {
    subject: "Your Nomos account was locked",
    ...render(
      `Hello ${fullName},`,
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
