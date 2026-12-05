import { redirect } from "next/navigation";

/** The app lives at /invoices; the proxy already sends visitors without a session to /sign-in. */
export default function Home() {
  redirect("/invoices");
}
