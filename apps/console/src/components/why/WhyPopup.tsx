"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { answerWhy } from "./actions";

type Item = { id: string; title: string; client: string };

// Minimal typing for the browser speech API (Chrome/Edge/Safari).
type Recognizer = {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null; onerror: (() => void) | null;
  start(): void; stop(): void;
};

export function WhyPopup({ item, more }: { item: Item; more: number }) {
  const [text, setText] = useState("");
  const [listening, setListening] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const [pending, start] = useTransition();
  const rec = useRef<Recognizer | null>(null);
  const base = useRef("");

  useEffect(() => {
    const w = window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
    setCanSpeak(Boolean(w.SpeechRecognition ?? w.webkitSpeechRecognition));
    setText("");
    return () => rec.current?.stop();
  }, [item.id]);

  function toggleMic() {
    if (listening) { rec.current?.stop(); return; }
    const w = window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = "en-US"; r.continuous = true; r.interimResults = true;
    base.current = text ? text.trimEnd() + " " : "";
    r.onresult = (e) => {
      let said = "";
      for (let i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
      setText(base.current + said);
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r; r.start(); setListening(true);
  }

  const send = (why: string) => { rec.current?.stop(); start(() => answerWhy(item.id, why)); };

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
          ? <button type="button" className={listening ? "mic on" : "mic"} onClick={toggleMic} aria-pressed={listening}>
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
