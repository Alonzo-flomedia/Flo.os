"use client";
import { useActionState } from "react";
import Link from "next/link";
import { createClientAction } from "./actions";

export default function NewClient() {
  const [state, action, pending] = useActionState(createClientAction, undefined);
  return (
    <main className="login">
      <h1>New client</h1>
      <p className="sub">Just the name and website. FLO.OS crawls the site right away; Google and everything else can be connected later.</p>
      <form action={action}>
        <input name="name" placeholder="Business name" required />
        <input name="website_url" placeholder="Website, e.g. https://example.com" required />
        <button disabled={pending}>{pending ? "Creating…" : "Create client"}</button>
        {state?.error && <p className="err">{state.error}</p>}
        <Link href="/" className="fine">Cancel</Link>
      </form>
    </main>
  );
}
