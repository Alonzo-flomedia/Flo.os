"use client";
import { useActionState, useTransition, type FormEvent } from "react";
import { connectBase44, type Base44ConnectState } from "@/app/c/[slug]/integrations/base44-actions";

/** Token and app link. Submitted by hand so a rejected attempt keeps what was typed. */
export function Base44ConnectForm({ slug }: { slug: string }) {
  const [state, action] = useActionState<Base44ConnectState, FormData>(connectBase44, {});
  const [pending, start] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    start(() => action(data));
  };
  return (
    <form onSubmit={submit} className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 8 }}>
      <input type="hidden" name="slug" value={slug} />
      <input type="text" name="app" placeholder="Base44 app link or app ID" autoComplete="off" required
             aria-label="Base44 app link or app ID" style={{ minWidth: 260 }} />
      <input type="password" name="token" placeholder="Base44 access token" autoComplete="off" required
             aria-label="Base44 access token" style={{ minWidth: 260 }} />
      <button disabled={pending}>{pending ? "Checking…" : "Connect"}</button>
      <p className="fine" style={{ width: "100%" }}>
        {state.error ? <b>{state.error}</b>
          : <>In Base44: Workspace settings → API keys and tokens → Personal access tokens → Create. Access: <b>one app</b> (this website). Permission: <b>Full access</b>. It&apos;s checked, then stored encrypted. Connecting changes nothing on the site.</>}
      </p>
    </form>
  );
}
