"use client";
import { useActionState, useTransition, type FormEvent } from "react";
import { connectCallRail, type ConnectState } from "@/app/c/[slug]/integrations/callrail-actions";

/** Key box, plus a company picker when the key sees more than one CallRail company.
 * Submitted by hand so the form isn't reset between the two steps (the key stays typed). */
export function CallRailConnectForm({ slug }: { slug: string }) {
  const [state, action] = useActionState<ConnectState, FormData>(connectCallRail, {});
  const [pending, start] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    start(() => action(data));
  };
  return (
    <form onSubmit={submit} className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 8 }}>
      <input type="hidden" name="slug" value={slug} />
      <input type="password" name="api_key" placeholder="CallRail API key" autoComplete="off" required
             aria-label="CallRail API key" style={{ minWidth: 260 }} />
      {state.companies && (
        <select name="company" required aria-label="CallRail company" defaultValue="">
          <option value="" disabled>Pick the company for this client</option>
          {state.companies.map((c) => <option key={c.ref} value={c.ref}>{c.label}</option>)}
        </select>
      )}
      <button disabled={pending}>{pending ? "Checking…" : "Connect"}</button>
      <p className="fine" style={{ width: "100%" }}>
        {state.error ? <b>{state.error}</b>
          : state.companies ? "This key sees several companies. Pick the one for this client."
          : "In CallRail: Settings → API keys. A read-only key is enough. It's checked, then stored encrypted."}
      </p>
    </form>
  );
}
