"use client";
import { useActionState, useState } from "react";
import type { LeadStatus } from "@flo-os/contracts";
import { addLead } from "./actions";

export function AddLead({ clientId, slug, sources, stages }: {
  clientId: string; slug: string;
  sources: { id: string; name: string }[];
  stages: { key: LeadStatus; label: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(addLead, undefined);
  if (!open) return <button onClick={() => setOpen(true)}>+ Add lead</button>;
  return (
    <form action={action} className="lead-form">
      <input type="hidden" name="client" value={clientId} />
      <input type="hidden" name="slug" value={slug} />
      <label>Came from
        <select name="source" required defaultValue="">
          <option value="" disabled>Choose…</option>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <label>Date received<input name="received_at" type="date" /></label>
      <label>Name<input name="contact_name" /></label>
      <label>Phone<input name="phone" type="tel" /></label>
      <label>Email<input name="email" type="email" /></label>
      <label>Service<input name="service" placeholder="e.g. roof replacement" /></label>
      <label>ZIP<input name="zip" inputMode="numeric" maxLength={5} /></label>
      <label>Stage
        <select name="status" defaultValue="new">
          {stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
      </label>
      <label>Job value (USD)<input name="job_value" inputMode="decimal" /></label>
      <label className="wide">Notes<textarea name="notes" rows={2} /></label>
      <div className="row wide">
        <button disabled={pending}>{pending ? "Saving…" : "Save lead"}</button>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>Close</button>
        {state?.ok && <span className="ok">{state.ok}</span>}
        {state?.error && <span className="err">{state.error}</span>}
      </div>
    </form>
  );
}
