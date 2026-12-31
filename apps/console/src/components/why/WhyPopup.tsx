"use client";
import { useEffect, useState, useTransition } from "react";
import { answerWhy } from "./actions";
import { useDictation } from "./useDictation";

type Item = { id: string; title: string; client: string };

export function WhyPopup({ item, more }: { item: Item; more: number }) {
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  const { listening, canSpeak, toggle, stop } = useDictation(text, setText);

  // Next question: stop listening and start with an empty box.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setText(""); return stop; }, [item.id]);

  const send = (why: string) => { stop(); start(() => answerWhy(item.id, why)); };

  return (
    <div className="why-pop" role="dialog" aria-label="Why did you make this change?">
      <div className="why-head">
        <b>Why?</b>
        <span className="fine">{item.client}{more > 0 ? ` · ${more} more waiting` : ""}</span>
      </div>
      <p className="why-what">{item.title}</p>
      <textarea
        rows={3} value={text} autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) send(text); }}
        placeholder={canSpeak ? "Type it or tap the mic. One sentence is plenty." : "One sentence is plenty."}
      />
      <div className="row" style={{ gap: 6, justifyContent: "space-between" }}>
        {canSpeak
          ? <button type="button" className={listening ? "mic on" : "mic"} onClick={toggle} aria-pressed={listening}>
              {listening ? "■ Stop" : "🎤 Speak"}
            </button>
          : <span />}
        <span className="row" style={{ gap: 6 }}>
          <button type="button" className="link" disabled={pending} onClick={() => send("")}>Skip</button>
          <button type="button" disabled={pending || !text.trim()} onClick={() => send(text)}>Save</button>
        </span>
      </div>
    </div>
  );
}
