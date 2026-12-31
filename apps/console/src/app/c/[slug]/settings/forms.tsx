"use client";
import { useActionState } from "react";
import type { Client } from "@flo-os/contracts";
import { invite, resendInvite, saveSettings, sendTestAlert } from "./actions";

const US_ZONES = [
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix",
  "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu",
];

export function SettingsForm({ client, slug }: { client: Client; slug: string }) {
  const [state, action, pending] = useActionState(saveSettings, undefined);
  const zones = US_ZONES.includes(client.business_timezone) ? US_ZONES : [client.business_timezone, ...US_ZONES];
  return (
    <form action={action} className="grid-form">
      <input type="hidden" name="client" value={client.id} />
      <input type="hidden" name="slug" value={slug} />
      <label>Business name<input name="name" defaultValue={client.name} required /></label>
      <label>Website <small>e.g. https://example.com</small>
        <input name="website_url" defaultValue={client.website_url ?? ""} placeholder="https://" />
      </label>
      <label>Time zone
        <select name="timezone" defaultValue={client.business_timezone}>
          {zones.map((z) => <option key={z} value={z}>{z.replace("America/", "").replace("_", " ")}</option>)}
        </select>
      </label>
      <label>Trades <small>comma-separated, e.g. roofing, siding</small>
        <input name="trades" defaultValue={client.trades.join(", ")} />
      </label>
      <label>Service ZIP codes <small>comma-separated</small>
        <textarea name="zips" rows={2} defaultValue={client.service_zips.join(", ")} />
      </label>
      <label>Monthly ad budget cap (USD) <small>leave blank if not set</small>
        <input name="budget" inputMode="decimal" defaultValue={client.monthly_budget_cap ?? ""} />
      </label>
      <div className="row">
        <button disabled={pending}>{pending ? "Saving…" : "Save settings"}</button>
        {state?.ok && <span className="ok">{state.ok}</span>}
        {state?.error && <span className="err">{state.error}</span>}
      </div>
    </form>
  );
}

export function ResendInvite({ id }: { id: string }) {
  const [state, action, pending] = useActionState(resendInvite, undefined);
  return (
    <form action={action}>
      <input type="hidden" name="invitation" value={id} />
      <button className="link" disabled={pending}>{pending ? "Sending…" : "Resend email"}</button>
      {state?.ok && <span className="ok"> {state.ok}</span>}
      {state?.error && <p className="err" style={{ margin: 0 }}>{state.error}</p>}
    </form>
  );
}

export function TestAlert() {
  const [state, action, pending] = useActionState(sendTestAlert, undefined);
  return (
    <form action={action} className="row">
      <button className="secondary" disabled={pending}>{pending ? "Sending…" : "Send test email"}</button>
      {state?.ok && <span className="ok">{state.ok}</span>}
      {state?.error && <span className="err">{state.error}</span>}
    </form>
  );
}

export function InviteForm({ clientId, slug, canInviteOperators }: {
  clientId: string; slug: string; canInviteOperators: boolean;
}) {
  const [state, action, pending] = useActionState(invite, undefined);
  return (
    <form action={action} className="row">
      <input type="hidden" name="client" value={clientId} />
      <input type="hidden" name="slug" value={slug} />
      <input name="email" type="email" placeholder="name@company.com" required style={{ minWidth: 240 }} />
      <select name="role" defaultValue="client_owner">
        <option value="client_owner">Client owner (sees their company)</option>
        {canInviteOperators && <option value="operator">Operator (Flo Media staff)</option>}
      </select>
      <button disabled={pending}>{pending ? "Inviting…" : "Invite"}</button>
      {state?.ok && <p className="ok" style={{ flexBasis: "100%", margin: 0 }}>{state.ok}</p>}
      {state?.error && <p className="err" style={{ flexBasis: "100%", margin: 0 }}>{state.error}</p>}
    </form>
  );
}
