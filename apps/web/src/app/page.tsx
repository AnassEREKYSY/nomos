import { redirect } from "next/navigation";

/** The app opens on the home dashboard; the proxy already sends visitors without a session to /sign-in. */
export default function Home() {
  redirect("/home");
}
