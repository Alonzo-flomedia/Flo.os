"use client";
import { useActionState, useState } from "react";
import { decide } from "@/app/memory/actions";
import { CALL_LABEL, CHECK_DAYS, type Call } from "@/lib/cards";
import { shiftDay } from "@/lib/time";
import { VoiceText } from "./why/VoiceText";

const HINT: Record<Call, string> = {
  act: "What's the plan, and why?", watch: "What are you waiting to see?", ignore: "Why doesn't this matter? (optional)",
};

/** Act, Watch or Ignore. `target` is a saved card, or an alert whose card may not exist yet. */
export function DecideForm({ target, today, start = null, why = "", cause = "" }: {
  target: { id: string } | { client: string; alert: "leads" | "clicks" }; today: string;
  /** What's already on the card, when changing a call. */
  start?: Call | null; why?: string; cause?: string;
}) {
  const [call, setCall] = useState<Call | null>(start);
  const [state, action, pending] = useActionState(decide, undefined);
  if (state?.ok) return <p className="ok" style={{ margin: "4px 0" }}>{state.ok}</p>;
  return (
    <form action={action} className="decide">
      {"id" in target ? <input type="hidden" name="id" value={target.id} />
        : <><input type="hidden" name="client" value={target.client} /><input type="hidden" name="alert" value={target.alert} /></>}
      <input type="hidden" name="call" value={call ?? ""} />
      <div className="row" style={{ gap: 6 }} role="group" aria-label="Your call">
        {(Object.keys(CALL_LABEL) as Call[]).map((c) => (
          <button key={c} type="button" className={call === c ? "" : "secondary"} aria-pressed={call === c} onClick={() => setCall(c)}>{CALL_LABEL[c]}</button>
        ))}
      </div>
      {call && (
        <div className="decide-more">
          <VoiceText name="call_why" label={HINT[call]} placeholder={HINT[call]} initial={why} />
          {call !== "ignore" && (
            <div className="row" style={{ gap: 10 }}>
              <input name="cause" defaultValue={cause} maxLength={1000} aria-label="Likely cause" placeholder="Likely cause (your best guess, optional)" style={{ flex: "1 1 240px" }} />
              <label className="fine">Check on <input key={call} name="review_on" type="date" required min={today} defaultValue={shiftDay(today, CHECK_DAYS[call])} /></label>
            </div>
          )}
          <div className="row"><button disabled={pending}>{pending ? "Saving…" : `Save: ${CALL_LABEL[call]}`}</button></div>
        </div>
      )}
      {state?.error && <p className="err" style={{ margin: 0 }}>{state.error}</p>}
    </form>
  );
}
