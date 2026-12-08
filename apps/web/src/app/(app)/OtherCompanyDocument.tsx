"use client";

import { useEffect } from "react";
import { switchCompany } from "@/lib/switch-company";
import docs from "./Documents.module.css";
import page from "./Page.module.css";

/**
 * A document link of another of the user's companies (a bookmark, a link from history): switches to that company and
 * opens the document there, instead of saying it doesn't exist.
 */
export function OtherCompanyDocument({
  companyId,
  companyName,
  href,
}: {
  companyId: string;
  companyName: string;
  href: string;
}) {
  useEffect(() => switchCompany(companyId, href), [companyId, href]);
  return (
    <main className={page.page}>
      <p className={docs.note} role="status">
        This document belongs to {companyName}. Opening it there…{" "}
        <button type="button" className={docs.inlineButton} onClick={() => switchCompany(companyId, href)}>
          Open now
        </button>
      </p>
    </main>
  );
}
